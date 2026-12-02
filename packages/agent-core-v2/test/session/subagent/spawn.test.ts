import { IEnvironmentService } from '#/app/environment/environment';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { LifecycleScope } from '#/app/scopes';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { IConfigService } from '#/app/config/config';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IFlagService } from '#/app/flag/flag';
import { ILogService } from '#/_base/log/log';
import {
  normalizeAgentProfile,
  type AgentProfile,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { ProfileData } from '#/agent/profile/profile';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentUserToolService } from '#/agent/userTool/userTool';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { Error2, ErrorCodes, isError2 } from '#/errors';
import { type Model } from '#/provider-catalog/model/catalog';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import type { EnvironmentBinding, EnvironmentLease } from '#/environment/environment';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { SECONDARY_MODEL_SECTION } from '#/session/subagent/configSection';
import { ISessionSubagentService } from '#/session/subagent/subagent';
import { SessionSubagentService } from '#/session/subagent/subagentService';
import {
  type SpawnedSubagent,
  type SpawnSubagentOptions,
  type SubagentSpawnPlan,
  type SubagentSpawnPlanInput,
} from '#/session/subagent/spawn';
import { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { EnvironmentRegistry } from '#/environment/environmentRegistry';

import { stubLog } from '../../_base/log/stubs';
import { stubFlag } from '../../app/flag/stubs';
import { StubConfigService } from '../../stubs';
import { stubAgentContext } from '../../agent/agentContext/stubs';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';

const CALLER_ID = 'main';

describe('SessionSubagentService planSpawn and spawn', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let callerData: ProfileData;
  let profiles: AgentProfile[];
  let modelIds: Set<string>;
  let modelMeta: Map<string, Partial<Model>>;
  let caller: IAgentScopeHandle;
  let createdHandles: Map<string, IAgentScopeHandle>;
  let createAgent: ReturnType<typeof vi.fn>;
  let acquireEnvironment: ReturnType<typeof vi.fn>;
  let acquireWhenReadyEnvironment: ReturnType<typeof vi.fn>;
  let callerPermissionMode: { mode: string; setMode: ReturnType<typeof vi.fn> };
  let createdPermissionMode: { mode: string; setMode: ReturnType<typeof vi.fn> };
  let callerUserTools: IAgentUserToolService;
  let createdUserTools: IAgentUserToolService;
  let lease: EnvironmentLease;
  let callerBinding: EnvironmentBinding;

  function userToolsStub(): IAgentUserToolService {
    return {
      _serviceBrand: undefined,
      list: () => [],
      inheritUserTools: vi.fn(),
      register: vi.fn(),
      unregister: vi.fn(),
    } as unknown as IAgentUserToolService;
  }

  function profileServiceStub(data: ProfileData): IAgentLoopService {
    return {
      _serviceBrand: undefined,
      data: () => data,
      getActiveToolNames: () => data.activeToolNames,
    } as unknown as IAgentLoopService;
  }

  function createdHandle(agentId: string): IAgentScopeHandle {
    return {
      id: agentId,
      kind: LifecycleScope.Agent,
      accessor: {
        get: (serviceId: unknown) => {
          if (serviceId === IAgentLoopService) {
            return profileServiceStub({ ...callerData, modelCapabilities: {} as never });
          }
          if (serviceId === IAgentPermissionModeService) return createdPermissionMode;
          if (serviceId === IAgentUserToolService) return createdUserTools;
          return undefined;
        },
      } as IAgentScopeHandle['accessor'],
      dispose: () => {},
    };
  }

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    ix.stub(IFlagService, stubFlag(true));
    callerData = {
      profileName: 'orchestrator',
      modelAlias: 'main-model',
      thinkingLevel: 'high',
      systemPrompt: 'caller prompt',
      modelCapabilities: {} as never,
    };
    profiles = [
      normalizeAgentProfile({
        name: 'coder',
        description: 'Coder',
        systemPrompt: () => 'coder',
      }),
      normalizeAgentProfile({
        name: 'explore',
        description: 'Explorer',
        systemPrompt: () => 'explore',
      }),
    ];
    modelIds = new Set(['main-model']);
    modelMeta = new Map();
    callerPermissionMode = { mode: 'auto', setMode: vi.fn() };
    createdPermissionMode = { mode: 'manual', setMode: vi.fn() };
    callerUserTools = userToolsStub();
    createdUserTools = userToolsStub();
    lease = {
      environment: new FakeEnvironment({ environmentId: 'acp:s1', generation: 'g1' }),
      track: (resource) => resource,
      dispose: vi.fn(),
    };
    acquireEnvironment = vi.fn(() => lease);
    acquireWhenReadyEnvironment = vi.fn(async () => lease);
    callerBinding = { environmentId: 'acp:s1' };
    caller = {
      id: CALLER_ID,
      kind: LifecycleScope.Agent,
      accessor: {
        get: (serviceId: unknown) => {
          if (serviceId === IAgentLoopService) return profileServiceStub(callerData);
          if (serviceId === IAgentPermissionModeService) return callerPermissionMode;
          if (serviceId === IAgentUserToolService) return callerUserTools;
          if (serviceId === IAgentEnvironmentService) {
            return {
              _serviceBrand: undefined,
              acquire: acquireEnvironment,
              acquireWhenReady: acquireWhenReadyEnvironment,
            };
          }
          if (serviceId === IAgentEnvironmentBindingService) {
            return {
              _serviceBrand: undefined,
              current: callerBinding,
            };
          }
          if (serviceId === IAgentScopeContext) {
            return {
              _serviceBrand: undefined,
              agentId: CALLER_ID,
              agentContext: stubAgentContext(CALLER_ID, 1),
              scope: () => '',
            };
          }
          return undefined;
        },
      } as IAgentScopeHandle['accessor'],
      dispose: () => {},
    };
    createdHandles = new Map();
    createAgent = vi.fn(async (input: { readonly agentId?: string } = {}) => {
      const agentId = input.agentId ?? 'agent-child';
      createdHandles.set(agentId, createdHandle(agentId));
      return stubAgentContext(agentId, 1);
    });
    ix.stub(IAgentLifecycleService, {
      _serviceBrand: undefined,
      onDidCreate: Event.None,
      onDidCreateScope: Event.None,
      onWillClose: Event.None,
      onDidClose: Event.None,
      create: createAgent,
      get: (agentId: string) => (agentId === CALLER_ID ? stubAgentContext(CALLER_ID, 1) : undefined),
      handleOf: (agentId: string) =>
        agentId === CALLER_ID ? caller : createdHandles.get(agentId),
      list: () => [stubAgentContext(CALLER_ID, 1)],
      remove: async () => {},
      broadcastPermissionMode: () => {},
    } as unknown as IAgentLifecycleService);
    ix.stub(ISessionAgentProfileCatalog, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None,
      get: (name: string) => profiles.find((profile) => profile.name === name),
      getDefault: () => profiles[0]!,
      list: () => profiles,
      inspect: (name: string) =>
        profiles.some((profile) => profile.name === name) ? { sourceId: 'builtin' } : undefined,
    } as unknown as ISessionAgentProfileCatalog);
    ix.stub(IProviderCatalogService, {
      _serviceBrand: undefined,
      aliases: () => [...modelIds],
      lookup: (alias: string) =>
        modelIds.has(alias) ? ({ id: alias, ...modelMeta.get(alias) } as Model) : undefined,
      get: (alias: string) => {
        if (!modelIds.has(alias)) {
          throw new Error2(
            ErrorCodes.CONFIG_INVALID,
            `Model "${alias}" is not configured in config.toml.`,
            { details: { model: alias } },
          );
        }
        return { id: alias, ...modelMeta.get(alias) } as Model;
      },
    } as unknown as IProviderCatalogService);
    ix.stub(ISessionContext, { _serviceBrand: undefined, cwd: '/repo', workspaceId: 'w1' } as unknown as ISessionContext);
    ix.stub(ILogService, stubLog());
    ix.stub(IEnvironmentService, new EnvironmentRegistry() as unknown as IEnvironmentService);
    ix.stub(IHostFileSystem, {} as IHostFileSystem);
    ix.stub(IAtomicDocumentStore, {
      _serviceBrand: undefined,
      get: async () => undefined,
    } as unknown as IAtomicDocumentStore);
    ix.stub(IAppendLogStore, {
      _serviceBrand: undefined,
      read: async function* () {},
    } as unknown as IAppendLogStore);
    ix.stub(IBootstrapService, {
      _serviceBrand: undefined,
      scope: (name: string) => name,
    } as unknown as IBootstrapService);
  });

  afterEach(() => {
    disposables.dispose();
  });

  function service(configValues: Record<string, unknown> = {}): ISessionSubagentService {
    ix.stub(IConfigService, new StubConfigService(configValues));
    ix.set(ISessionSubagentService, new SyncDescriptor(SessionSubagentService));
    return ix.get(ISessionSubagentService);
  }

  async function planSpawnError(
    svc: ISessionSubagentService,
    input: SubagentSpawnPlanInput,
  ): Promise<Error2> {
    try {
      await svc.planSpawn(input);
    } catch (error) {
      if (!isError2(error)) throw error;
      return error;
    }
    throw new Error('planSpawn did not throw');
  }

  async function spawnError(
    svc: ISessionSubagentService,
    options: SpawnSubagentOptions,
  ): Promise<Error2> {
    try {
      await svc.spawn(options);
    } catch (error) {
      if (!isError2(error)) throw error;
      return error;
    }
    throw new Error('spawn did not throw');
  }

  function spawnChild(svc: ISessionSubagentService): Promise<SpawnedSubagent> {
    return svc.spawn({
      callerAgentId: CALLER_ID,
      plan: { profileName: 'coder', model: 'provider/fast', modelSource: 'secondary_pool', thinking: 'low' },
      labels: { parentAgentId: 'main' },
      prompt: 'Review the file',
    });
  }

  it('rejects an unknown subagent type', async () => {
    const svc = service();

    const error = await planSpawnError(svc, { callerAgentId: CALLER_ID, profileName: 'ghost' });

    expect(error.code).toBe(ErrorCodes.PROFILE_UNKNOWN);
    expect(error.message).toBe('Unknown agent type: "ghost"');
  });

  it('rejects a subagent type outside the caller allowlist', async () => {
    callerData = { ...callerData, subagents: ['explore'] };
    const svc = service();

    const error = await planSpawnError(svc, { callerAgentId: CALLER_ID, profileName: 'coder' });

    expect(error.code).toBe(ErrorCodes.AGENT_TYPE_NOT_ALLOWED);
    expect(error.message).toBe(
      'Subagent type "coder" is not allowed for this agent. Allowed subagent types: explore.',
    );
  });

  it('rejects when the caller agent has no model bound', async () => {
    callerData = { ...callerData, modelAlias: undefined };
    const svc = service();

    const error = await planSpawnError(svc, { callerAgentId: CALLER_ID, profileName: 'coder' });

    expect(error.code).toBe(ErrorCodes.MODEL_NOT_CONFIGURED);
    expect(error.message).toBe('Caller agent has no model bound');
  });

  it('wraps an unresolvable pool model with the secondary-model config hint', async () => {
    const svc = service(
      {
        [SECONDARY_MODEL_SECTION]: {
          defaultModel: 'provider/bad',
          models: { 'provider/bad': 'broken' },
        },
      },
    );

    const error = await planSpawnError(svc, {
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/bad',
    });

    expect(error.code).toBe(ErrorCodes.CONFIG_INVALID);
    expect(error.message).toContain('Model "provider/bad" is not configured in config.toml.');
    expect(error.message).toContain('comes from [secondary_model.models]');
  });

  it('passes the pool entry effort as the subagent thinking regardless of [thinking]', async () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', {
      spec: {
        provider: 'test',
        name: 'provider/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high', 'max'] },
      },
    });
    const svc = service(
      {
        [SECONDARY_MODEL_SECTION]: {
          models: { 'provider/fast': { description: 'fast model', effort: 'max' } },
        },
        thinking: { enabled: false },
      },
    );

    const plan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/fast',
    });

    expect(plan).toEqual({
      profileName: 'coder',
      model: 'provider/fast',
      modelSource: 'secondary_pool',
      thinking: 'max',
    });
  });

  it('prefers the pool entry effort over the bound model default_effort', async () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', {
      spec: {
        provider: 'test',
        name: 'provider/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high', 'max'], defaultEffort: 'high' },
      },
    });
    const svc = service(
      {
        [SECONDARY_MODEL_SECTION]: {
          models: { 'provider/fast': { description: 'fast model', effort: 'max' } },
        },
      },
    );

    const plan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/fast',
    });

    expect(plan.thinking).toBe('max');
  });

  it('rejects a pool effort the bound model cannot honor at plan time', async () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', {
      spec: {
        provider: 'test',
        name: 'provider/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high'] },
      },
    });
    const entryEffort = service({
      [SECONDARY_MODEL_SECTION]: {
        defaultModel: 'provider/fast',
        models: { 'provider/fast': { description: 'fast', effort: 'max' } },
      },
    });
    const entryError = await planSpawnError(entryEffort, {
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/fast',
    });
    expect(entryError.code).toBe(ErrorCodes.CONFIG_INVALID);
    expect(entryError.message).toBe(
      '[secondary_model.models]."provider/fast".effort "max" is not supported by model "provider/fast". Supported efforts: low, high.',
    );
  });

  it.each(['openai', 'openai_responses'] as const)(
    'rejects effort = "off" at plan time for %s reasoning models without off_effort, while allowing off_effort or anthropic',
    async (protocol) => {
      modelIds.add('provider/reasoner');
      modelMeta.set('provider/reasoner', {
        protocol,
        spec: {
          provider: 'test',
          name: 'provider/reasoner',
          capability: { thinking: true },
          thinking: { supportEfforts: ['low', 'medium', 'high'] },
        },
      });
      const rejected = service({
        [SECONDARY_MODEL_SECTION]: { models: { 'provider/reasoner': { effort: 'off' } } },
      });
      const error = await planSpawnError(rejected, { callerAgentId: CALLER_ID, profileName: 'coder' });
      expect(error.code).toBe(ErrorCodes.CONFIG_INVALID);
      expect(error.message).toContain(
        '[secondary_model.models]."provider/reasoner".effort "off" cannot disable thinking for model "provider/reasoner":',
      );
      expect(error.message).toContain('declares no off effort');

      modelMeta.set('provider/reasoner', {
        protocol,
        spec: {
          provider: 'test',
          name: 'provider/reasoner',
          capability: { thinking: true },
          thinking: { supportEfforts: ['low', 'medium', 'high'], offEffort: 'none' },
        },
      });
      const withOffEffort = service({
        [SECONDARY_MODEL_SECTION]: { models: { 'provider/reasoner': { effort: 'off' } } },
      });
      expect(
        (await withOffEffort.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' })).thinking,
      ).toBe('off');

      modelMeta.set('provider/reasoner', {
        protocol: 'anthropic',
        spec: {
          provider: 'test',
          name: 'provider/reasoner',
          capability: { thinking: true },
          thinking: { supportEfforts: ['low', 'medium', 'high'] },
        },
      });
      const anthropicOff = service({
        [SECONDARY_MODEL_SECTION]: { models: { 'provider/reasoner': { effort: 'off' } } },
      });
      expect(
        (await anthropicOff.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' })).thinking,
      ).toBe('off');
    },
  );

  it('allows custom efforts on thinking-capable anthropic models at plan time while rejecting non-thinking anthropic models', async () => {
    modelIds.add('anthropic/claude').add('anthropic/plain');
    modelMeta.set('anthropic/claude', {
      protocol: 'anthropic',
      spec: {
        provider: 'anthropic',
        name: 'anthropic/claude',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high'] },
      },
    });
    modelMeta.set('anthropic/plain', {
      protocol: 'anthropic',
      spec: {
        provider: 'anthropic',
        name: 'anthropic/plain',
        capability: { thinking: false },
      },
    });

    const allowed = service({
      [SECONDARY_MODEL_SECTION]: { models: { 'anthropic/claude': { effort: 'max' } } },
    });
    expect(
      (await allowed.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' })).thinking,
    ).toBe('max');

    const rejected = service({
      [SECONDARY_MODEL_SECTION]: { models: { 'anthropic/plain': { effort: 'high' } } },
    });
    const error = await planSpawnError(rejected, { callerAgentId: CALLER_ID, profileName: 'coder' });
    expect(error.code).toBe(ErrorCodes.CONFIG_INVALID);
    expect(error.message).toBe(
      '[secondary_model.models]."anthropic/plain".effort "high" is set but model "anthropic/plain" does not support thinking.',
    );
  });

  it('auto-binds a single candidate and requires the model parameter when multiple candidates exist', async () => {
    modelIds.add('provider/fast').add('provider/smart');
    const lone = service({ [SECONDARY_MODEL_SECTION]: { models: { 'provider/fast': 'fast' } } });
    const lonePlan = await lone.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' });
    expect(lonePlan).toEqual({
      profileName: 'coder',
      model: 'provider/fast',
      modelSource: 'secondary_pool',
      thinking: 'off',
    });

    const multi = service({
      [SECONDARY_MODEL_SECTION]: {
        models: { 'provider/fast': 'fast', 'provider/smart': 'smart' },
      },
    });
    const multiError = await planSpawnError(multi, { callerAgentId: CALLER_ID, profileName: 'coder' });
    expect(multiError.code).toBe(ErrorCodes.VALIDATION_FAILED);
    expect(multiError.message).toBe(
      'The model parameter is required because multiple subagent models are configured. Available models: provider/fast, provider/smart.',
    );

    const following = service({
      [SECONDARY_MODEL_SECTION]: { followMain: true, models: { 'provider/fast': 'fast' } },
    });
    const followingError = await planSpawnError(following, {
      callerAgentId: CALLER_ID,
      profileName: 'coder',
    });
    expect(followingError.code).toBe(ErrorCodes.VALIDATION_FAILED);
    expect(followingError.details).toEqual({ availableModels: ['main-model', 'provider/fast'] });
  });

  it('inherits the caller model and live thinking only when follow_main offers it by alias', async () => {
    modelIds.add('provider/deep');
    modelMeta.set('provider/deep', {
      spec: {
        provider: 'test',
        name: 'provider/deep',
        capability: { thinking: true },
        thinking: { supportEfforts: ['max'] },
      },
    });
    const following = service({
      [SECONDARY_MODEL_SECTION]: {
        followMain: true,
        models: { 'provider/deep': 'deep reasoning' },
      },
    });

    const explicitCaller = await following.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'main-model',
    });
    expect(explicitCaller).toEqual({
      profileName: 'coder',
      model: 'main-model',
      modelSource: 'inherited',
      thinking: 'high',
    });

    const deep = await following.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/deep',
    });
    expect(deep).toMatchObject({ model: 'provider/deep', modelSource: 'secondary_pool', thinking: 'max' });

    await expect(
      following.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder', model: 'provider/other' }),
    ).rejects.toThrow('Invalid model "provider/other". Available models: main-model, provider/deep.');

    const notFollowing = service({
      [SECONDARY_MODEL_SECTION]: { models: { 'provider/deep': 'deep reasoning' } },
    });
    await expect(
      notFollowing.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder', model: 'main-model' }),
    ).rejects.toThrow('Invalid model "main-model". Available models: provider/deep.');
  });

  it('merges follow_main with a same-alias pool or provider entry: inherits without entry effort, binds pool effort when set', async () => {
    modelIds.add('provider/fast');
    modelMeta.set('main-model', {
      spec: {
        provider: 'test',
        name: 'main-model',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
      },
    });
    modelMeta.set('provider/fast', {
      spec: { provider: 'test', name: 'provider/fast' },
    });

    const mergedModels = service({
      [SECONDARY_MODEL_SECTION]: {
        followMain: true,
        models: { 'main-model': 'deep reasoning', 'provider/fast': 'fast' },
      },
    });
    expect(
      await mergedModels.planSpawn({
        callerAgentId: CALLER_ID,
        profileName: 'coder',
        model: 'main-model',
      }),
    ).toEqual({
      profileName: 'coder',
      model: 'main-model',
      modelSource: 'inherited',
      thinking: 'high',
    });

    const mergedProviders = service({
      [SECONDARY_MODEL_SECTION]: {
        followMain: true,
        providers: ['test'],
      },
    });
    expect(
      await mergedProviders.planSpawn({
        callerAgentId: CALLER_ID,
        profileName: 'coder',
        model: 'main-model',
      }),
    ).toEqual({
      profileName: 'coder',
      model: 'main-model',
      modelSource: 'inherited',
      thinking: 'high',
    });

    const withEntryEffort = service({
      [SECONDARY_MODEL_SECTION]: {
        followMain: true,
        models: { 'main-model': { effort: 'low' }, 'provider/fast': '' },
      },
    });
    expect(
      await withEntryEffort.planSpawn({
        callerAgentId: CALLER_ID,
        profileName: 'coder',
        model: 'main-model',
      }),
    ).toEqual({
      profileName: 'coder',
      model: 'main-model',
      modelSource: 'secondary_pool',
      thinking: 'low',
    });

    const withoutFollowMain = service({
      [SECONDARY_MODEL_SECTION]: {
        models: { 'main-model': 'deep reasoning', 'provider/fast': '' },
      },
    });
    expect(
      await withoutFollowMain.planSpawn({
        callerAgentId: CALLER_ID,
        profileName: 'coder',
        model: 'main-model',
      }),
    ).toEqual({
      profileName: 'coder',
      model: 'main-model',
      modelSource: 'secondary_pool',
      thinking: 'low',
    });
  });

  it('falls back to the bound model default_effort when the section declares none', async () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', {
      spec: {
        provider: 'test',
        name: 'provider/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high', 'max'], defaultEffort: 'max' },
      },
    });
    const svc = service(
      {
        [SECONDARY_MODEL_SECTION]: {
          defaultModel: 'provider/fast',
          models: { 'provider/fast': 'fast model' },
        },
      },
    );

    const plan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/fast',
    });

    expect(plan.thinking).toBe('max');
  });

  it('keeps a pool model on its own default when thinking is disabled globally', async () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', {
      spec: {
        provider: 'test',
        name: 'provider/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high', 'max'], defaultEffort: 'max' },
      },
    });
    const svc = service(
      {
        [SECONDARY_MODEL_SECTION]: {
          defaultModel: 'provider/fast',
          models: { 'provider/fast': 'fast model' },
        },
        thinking: { enabled: false },
      },
    );

    const plan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/fast',
    });

    expect(plan.thinking).toBe('max');
  });

  it('turns thinking off for a pool model through an entry effort = "off"', async () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', {
      spec: {
        provider: 'test',
        name: 'provider/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high', 'max'], defaultEffort: 'max', offEffort: 'none' },
      },
    });
    const svc = service({
      [SECONDARY_MODEL_SECTION]: { models: { 'provider/fast': { effort: 'off' } } },
    });

    const plan = await svc.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' });

    expect(plan.thinking).toBe('off');
  });

  it('treats a blank entry effort as unset instead of reading [thinking].effort', async () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', {
      spec: {
        provider: 'test',
        name: 'provider/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'medium', 'high'] },
      },
    });
    const svc = service({
      [SECONDARY_MODEL_SECTION]: { models: { 'provider/fast': { effort: ' ' } } },
      thinking: { effort: 'low' },
    });

    const plan = await svc.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' });

    expect(plan.thinking).toBe('medium');
  });

  it('keeps an always-thinking pool model on its own default when thinking is disabled globally', async () => {
    modelIds.add('provider/reasoner');
    modelMeta.set('provider/reasoner', {
      spec: {
        provider: 'test',
        name: 'provider/reasoner',
        capability: { thinking: true },
        thinking: { alwaysThinking: true, supportEfforts: ['low', 'high', 'max'] },
      },
    });
    const svc = service({
      [SECONDARY_MODEL_SECTION]: { defaultModel: 'provider/reasoner' },
      thinking: { enabled: false, effort: 'low' },
    });

    const plan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/reasoner',
    });

    expect(plan.thinking).toBe('high');
  });

  it('resolves a pool model without a valid declared default to its own middle effort, ignoring [thinking].effort', async () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', {
      spec: {
        provider: 'test',
        name: 'provider/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'medium', 'high'], defaultEffort: 'max' },
      },
    });
    const svc = service(
      {
        [SECONDARY_MODEL_SECTION]: {
          defaultModel: 'provider/fast',
          models: { 'provider/fast': 'fast model' },
        },
        thinking: { effort: 'low' },
      },
    );

    const plan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/fast',
    });

    expect(plan.thinking).toBe('medium');
  });

  it('ignores the removed [secondary_model].default_effort and binds the model default', async () => {
    modelIds.add('provider/fast');
    modelMeta.set('provider/fast', {
      spec: {
        provider: 'test',
        name: 'provider/fast',
        capability: { thinking: true },
        thinking: { supportEfforts: ['low', 'high', 'max'] },
      },
    });
    const svc = service(
      {
        [SECONDARY_MODEL_SECTION]: {
          defaultModel: 'provider/fast',
          defaultEffort: 'max',
        },
      },
    );

    const plan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/fast',
    });

    expect(plan).toEqual({
      profileName: 'coder',
      model: 'provider/fast',
      modelSource: 'secondary_pool',
      thinking: 'high',
    });
  });

  it('inherits the caller model and thinking when no pool is configured', async () => {
    const svc = service({});

    const plan = await svc.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' });

    expect(plan).toEqual({
      profileName: 'coder',
      model: 'main-model',
      modelSource: 'inherited',
      thinking: 'high',
    });
  });

  it('creates the child with the plan binding from the spawn plan', async () => {
    const svc = service();

    await spawnChild(svc);

    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: { profile: 'coder', model: 'provider/fast', thinking: 'low' },
      }),
    );
  });

  it('creates the child with the task labels from the spawn plan', async () => {
    const svc = service();

    await spawnChild(svc);

    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ labels: { parentAgentId: 'main' } }),
    );
  });

  it('creates the child on the acquired environment lease', async () => {
    const svc = service();

    await spawnChild(svc);

    expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({ environmentId: 'acp:s1' }));
  });

  it('inherits the caller binding when the requested environment matches the current one', async () => {
    callerBinding = { environmentId: 'acp:s1', cwd: '/remote/repo' };
    const svc = service();

    await spawnChild(svc);

    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: 'acp:s1', environmentCwd: '/remote/repo' }),
    );
  });

  it('inherits the caller permission mode and user tools', async () => {
    const svc = service();

    await spawnChild(svc);

    expect(createdPermissionMode.setMode).toHaveBeenCalledWith('auto');
    expect(createdUserTools.inheritUserTools).toHaveBeenCalledWith(callerUserTools);
  });

  it('applies the profile prompt prefix to the spawned prompt', async () => {
    profiles = [
      normalizeAgentProfile({
        name: 'coder',
        description: 'Coder',
        promptPrefix: async () => 'FIXED-PREFIX',
        systemPrompt: () => 'coder',
      }),
    ];
    const svc = service();

    const spawned = await spawnChild(svc);

    expect(spawned).toEqual({
      agentId: 'agent-child',
      profileName: 'coder',
      model: 'provider/fast',
      modelSource: 'secondary_pool',
      promptText: 'FIXED-PREFIX\n\nReview the file',
    });
  });

  it('releases the environment lease after spawn', async () => {
    const svc = service();

    await spawnChild(svc);

    expect(lease.dispose).toHaveBeenCalled();
  });

  it('wraps a create rejection with the secondary-model config hint', async () => {
    createAgent.mockRejectedValueOnce(
      new Error2(
        ErrorCodes.CONFIG_INVALID,
        'Model "provider/bad" is not configured in config.toml.',
        { details: { model: 'provider/bad' } },
      ),
    );
    const svc = service();

    const error = await spawnError(svc, {
      callerAgentId: CALLER_ID,
      plan: { profileName: 'coder', model: 'provider/bad', modelSource: 'secondary_pool', thinking: 'low' },
      prompt: 'Review the file',
    });

    expect(error.code).toBe(ErrorCodes.CONFIG_INVALID);
    expect(error.message).toContain('Model "provider/bad" is not configured in config.toml.');
    expect(error.message).toContain('comes from [secondary_model.models]');
  });

  it('spawn throws before creating anything when the caller environment lease fails', async () => {
    acquireWhenReadyEnvironment.mockImplementation(() => {
      throw new Error('process capability is no longer available');
    });
    const svc = service();
    const plan: SubagentSpawnPlan = {
      profileName: 'coder',
      model: 'main-model',
      thinking: 'high',
    };

    await expect(
      svc.spawn({ callerAgentId: CALLER_ID, plan, prompt: 'Review the file' }),
    ).rejects.toThrow('process capability is no longer available');

    expect(createAgent).not.toHaveBeenCalled();
  });
});
