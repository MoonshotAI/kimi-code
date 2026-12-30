import { IEnvironmentService } from '#/app/environment/environment';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { LifecycleScope } from '#/app/scopes';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IFlagService } from '#/app/flag/flag';
import { ILogService } from '#/_base/log/log';
import type { AgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IBuiltinAgentProfileLoader } from '#/app/agentProfileCatalog/builtinAgentProfileLoader';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { ProfileData } from '#/agent/profile/profile';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentUserToolService } from '#/agent/userTool/userTool';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { Error2, ErrorCodes, isError2 } from '#/errors';
import { type Model } from '#/features/providerCatalog/catalog/model/catalog';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import type { EnvironmentBinding, EnvironmentLease } from '#/environment/environment';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { DEFAULT_SUBAGENT_PROFILE } from '#/session/agentLifecycle/profile/profiles';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { SECONDARY_MODEL_SECTION } from '#/features/subagent/session/configSection';
import { ISessionSubagentService } from '#/features/subagent/session/subagent';
import { SessionSubagentService } from '#/features/subagent/session/subagentService';
import {
  type SpawnedSubagent,
  type SpawnSubagentOptions,
  type SubagentSpawnPlan,
  type SubagentSpawnPlanInput,
} from '#/features/subagent/session/spawn';
import { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { EnvironmentRegistry } from '#/environment/environmentRegistry';

import { stubLog } from '../../../_base/log/stubs';
import { stubFlag } from '../../../app/flag/stubs';
import { StubConfigService } from '../../../stubs';
import { stubAgentContext } from '../../../agent/agentContext/stubs';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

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
  let telemetryRecords: Array<{ event: string; properties: unknown }>;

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
      {
        name: 'coder',
        description: 'Coder',
        renderSystemPrompt: (ctx) => ({ text: 'coder', environment: { cwd: ctx.cwd ?? '' } }),
      },
      {
        name: 'explore',
        description: 'Explorer',
        renderSystemPrompt: (ctx) => ({ text: 'explore', environment: { cwd: ctx.cwd ?? '' } }),
      },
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
    telemetryRecords = [];
    caller = {
      id: CALLER_ID,
      kind: LifecycleScope.Agent,
      accessor: {
        get: (serviceId: unknown) => {
          if (serviceId === IAgentLoopService) return profileServiceStub(callerData);
          if (serviceId === ITelemetryService) {
            return {
              ...noopTelemetryService,
              track2: (event: string, properties: unknown) => {
                telemetryRecords.push({ event, properties });
              },
            };
          }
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
    } as unknown as IAgentLifecycleService);
    ix.stub(IBuiltinAgentProfileLoader, {
      _serviceBrand: undefined,
      get: (name: string) => profiles.find((profile) => profile.name === name),
      getDefault: () => profiles[0]!,
      list: () => profiles,
    });
    ix.stub(ISessionAgentProfileCatalog, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None,
      get: (name: string) => profiles.find((profile) => profile.name === name),
      getDefault: () => profiles[0]!,
      list: () => profiles,
      inspect: (name: string) =>
        profiles.some((profile) => profile.name === name)
          ? { sourceId: name === 'agent' ? 'builtin' : 'workspace' }
          : undefined,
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
      plan: { profileName: 'coder', profile: profiles[0], model: 'provider/fast', modelSource: 'secondary_pool', thinking: 'low' },
      labels: { parentAgentId: 'main' },
      prompt: 'Review the file',
    });
  }

  it('rejects an unknown subagent type and suggests omitting subagent_type', async () => {
    const svc = service();

    const error = await planSpawnError(svc, { callerAgentId: CALLER_ID, profileName: 'ghost' });

    expect(error.code).toBe(ErrorCodes.PROFILE_UNKNOWN);
    expect(error.message).toBe(
      'Unknown agent type: "ghost". Omit subagent_type to use the default subagent, or pass one of: coder, explore.',
    );

    profiles = [
      {
        name: 'agent',
        description: 'Default',
        renderSystemPrompt: (ctx) => ({ text: 'agent', environment: { cwd: ctx.cwd ?? '' } }),
      },
    ];
    const emptyError = await planSpawnError(svc, { callerAgentId: CALLER_ID, profileName: 'ghost' });
    expect(emptyError.code).toBe(ErrorCodes.PROFILE_UNKNOWN);
    expect(emptyError.message).toBe(
      'Unknown agent type: "ghost". No custom agent types are configured; omit subagent_type to use the default subagent.',
    );

    callerData = { ...callerData, subagents: ['subagent', 'coder'] };
    profiles = [
      {
        name: 'coder',
        description: 'Custom coder',
        renderSystemPrompt: (ctx) => ({ text: 'coder', environment: { cwd: ctx.cwd ?? '' } }),
      },
    ];
    const allowlistError = await planSpawnError(svc, {
      callerAgentId: CALLER_ID,
      profileName: 'ghost',
    });
    expect(allowlistError.code).toBe(ErrorCodes.PROFILE_UNKNOWN);
    expect(allowlistError.message).toBe(
      'Unknown agent type: "ghost". Omit subagent_type to use the default subagent, or pass one of: coder.',
    );
  });

  it('binds the builtin default subagent profile when profileName is omitted, even if a custom subagent.md exists', async () => {
    const customSubagent: AgentProfile = {
      name: 'subagent',
      description: 'Custom subagent',
      renderSystemPrompt: (ctx) => ({ text: 'custom-subagent', environment: { cwd: ctx.cwd ?? '' } }),
    };
    profiles = [
      {
        name: 'agent',
        description: 'Default',
        renderSystemPrompt: (ctx) => ({ text: 'agent', environment: { cwd: ctx.cwd ?? '' } }),
      },
      customSubagent,
    ];
    const svc = service();

    const omittedPlan = await svc.planSpawn({ callerAgentId: CALLER_ID });
    expect(omittedPlan).toEqual({
      profileName: 'subagent',
      profile: DEFAULT_SUBAGENT_PROFILE,
      model: 'main-model',
      modelSource: 'inherited',
      thinking: 'high',
    });

    profiles = [
      {
        name: 'agent',
        description: 'Default',
        renderSystemPrompt: (ctx) => ({ text: 'agent', environment: { cwd: ctx.cwd ?? '' } }),
      },
    ];
    const explicitDefaultPlan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'subagent',
    });
    expect(explicitDefaultPlan).toEqual(omittedPlan);
  });

  it('falls back to the builtin default subagent for legacy "coder" unless a custom coder exists', async () => {
    const svc = service();

    const customCoderPlan = await svc.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' });
    expect(customCoderPlan.profileName).toBe('coder');
    expect(customCoderPlan.profile).toBe(profiles[0]);

    profiles = [
      {
        name: 'agent',
        description: 'Default',
        renderSystemPrompt: (ctx) => ({ text: 'agent', environment: { cwd: ctx.cwd ?? '' } }),
      },
    ];
    const legacyPlan = await svc.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' });
    expect(legacyPlan).toEqual(await svc.planSpawn({ callerAgentId: CALLER_ID }));

    callerData = { ...callerData, subagents: ['coder'] };
    const allowlistedLegacyPlan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
    });
    expect(allowlistedLegacyPlan).toEqual(legacyPlan);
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

  it('prefers the pool entry effort over the bound model default and global [thinking]', async () => {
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
        thinking: { enabled: false },
      },
    );

    const plan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/fast',
    });

    expect(plan).toMatchObject({
      profileName: 'coder',
      model: 'provider/fast',
      modelSource: 'secondary_pool',
      thinking: 'max',
    });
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

  it('auto-binds a single candidate and requires the model parameter when multiple candidates exist', async () => {
    modelIds.add('provider/fast').add('provider/smart');
    const lone = service({ [SECONDARY_MODEL_SECTION]: { models: { 'provider/fast': 'fast' } } });
    const lonePlan = await lone.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' });
    expect(lonePlan).toMatchObject({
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
      [SECONDARY_MODEL_SECTION]: { models: { 'provider/reasoner': '' } },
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
          models: { 'provider/fast': '' },
          defaultEffort: 'max',
        },
      },
    );

    const plan = await svc.planSpawn({
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'provider/fast',
    });

    expect(plan).toMatchObject({
      profileName: 'coder',
      model: 'provider/fast',
      modelSource: 'secondary_pool',
      thinking: 'high',
    });
  });

  it('inherits the caller model and thinking when no pool is configured', async () => {
    const svc = service({});

    const plan = await svc.planSpawn({ callerAgentId: CALLER_ID, profileName: 'coder' });

    expect(plan).toMatchObject({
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
        binding: expect.objectContaining({ profile: 'coder', model: 'provider/fast', thinking: 'low' }),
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

    const spawned = await spawnChild(svc);

    expect(createdPermissionMode.setMode).toHaveBeenCalledWith('auto');
    expect(createdUserTools.inheritUserTools).toHaveBeenCalledWith(callerUserTools);
    expect(spawned).toEqual({
      agentId: 'agent-child',
      profileName: 'coder',
      model: 'provider/fast',
      modelSource: 'secondary_pool',
      promptText: 'Review the file',
    });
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
    expect(telemetryRecords).toContainEqual({
      event: 'subagent_spawn_failed',
      properties: expect.objectContaining({
        subagent_name: 'coder',
        parent_agent_id: CALLER_ID,
        caller_model: 'main-model',
        bound_model: 'provider/bad',
        reason: 'model_invalid',
        error_code: 'config.invalid',
      }),
    });
  });

  it('tracks subagent_spawn_failed when planSpawn rejects an out-of-pool model', async () => {
    modelIds.add('provider/fast');
    const svc = service({
      [SECONDARY_MODEL_SECTION]: { models: { 'provider/fast': 'fast' } },
    });

    const error = await planSpawnError(svc, {
      callerAgentId: CALLER_ID,
      profileName: 'coder',
      model: 'main-model',
    });

    expect(error.code).toBe(ErrorCodes.CONFIG_INVALID);
    expect(telemetryRecords).toEqual([
      {
        event: 'subagent_spawn_failed',
        properties: {
          subagent_name: 'coder',
          parent_agent_id: CALLER_ID,
          caller_model: 'main-model',
          requested_model: 'main-model',
          bound_model: undefined,
          pool_models: 'provider/fast',
          pool_size: 1,
          follow_main: false,
          reason: 'out_of_pool',
          error_code: 'config.invalid',
        },
      },
    ]);
  });
});
