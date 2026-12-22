import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore, toDisposable } from '#/_base/di/lifecycle';
import { type CollectionToken, type CollectionView } from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { createDecorator } from '#/_base/di/instantiation';
import { type InstantiationService } from '#/_base/di/instantiationService';
import { Service } from '#/_base/di/service';
import { LifecycleScope } from '#/app/scopes';
import {
  ScopeActivation,
  createAppScope,
  type Scope,
  type ScopeSeed,
  type ScopedServiceAdder,
} from '#/_base/di/scope';
import { createScopedTestHost, createServices } from '#/_base/di/test';
import { IEventBus } from '#/app/event/eventBus';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { IFlagService } from '#/app/flag/flag';
import { Emitter, Event } from '#/_base/event';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { ProfileData } from '#/agent/profile/profile';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';
import { AgentToolActivationService } from '#/agent/toolActivation/toolActivationService';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { isToolActive } from '#/agent/toolPolicy/evaluate';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import {
  BuiltinToolAssemblyService,
  IBuiltinToolAssemblyService,
} from '#/agent/toolRegistry/builtinToolAssemblyService';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { builtinToolContributions } from '#/app/composition/builtinTools';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { SELECT_TOOLS_TOOL_NAME } from '#/features/toolSelect/toolSelect';
import { SubagentFeature } from '#/features/subagent/subagentFeature';
import { toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { ISessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGate';
import type { Environment, EnvironmentCapability } from '#/environment/environment';
import { IAgentToolExecutorService, type NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { stubToolExecutorEvents } from '../toolExecutor/stubs';
import type { ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';

class StubTool implements NativeAgentTool {
  declare readonly _serviceBrand: undefined;
  readonly description = 'stub';
  readonly parameters: Record<string, unknown> = {};
  constructor(readonly name: string) {}
  prepare(): ToolPreparation<AgentToolPrepared> {
    return { type: 'synthetic', prepared: { approvalRule: this.name }, result: failedToolReturn('stub') };
  }
  execute(): ToolReturn {
    return failedToolReturn('stub');
  }
}

const IAlphaTool = createDecorator<NativeAgentTool>('activationTestAlphaTool');
const IBetaTool = createDecorator<NativeAgentTool>('activationTestBetaTool');
const IGammaTool = createDecorator<NativeAgentTool>('activationTestGammaTool');
const IAgentStubTool = createDecorator<NativeAgentTool>('activationTestAgentTool');
const ISelectToolsStub = createDecorator<NativeAgentTool>('activationTestSelectToolsStub');

let alphaConstructions = 0;
let betaConstructions = 0;
let gammaConstructions = 0;

class AlphaTool extends StubTool {
  constructor() {
    super('Alpha');
    alphaConstructions += 1;
  }
}

class BetaTool extends StubTool {
  constructor() {
    super('Beta');
    betaConstructions += 1;
  }
}

class GammaTool extends StubTool {
  constructor() {
    super('Gamma');
    gammaConstructions += 1;
  }
}

class AgentStubTool extends StubTool {
  constructor() {
    super('Agent');
  }
}

class SelectToolsStub extends StubTool {
  constructor() {
    super(SELECT_TOOLS_TOOL_NAME);
  }
}

let contributions: AgentToolContribution[] = [];

class TestContributionAssembly extends Service {
  constructor() {
    super();
    for (const record of contributions) {
      this.provide(AgentToolContribution, record);
    }
  }
}

const IDynamicToolProvider = createDecorator<DynamicToolProvider>(
  'activationTestDynamicToolProvider',
);
class DynamicToolProvider extends Service {
  declare readonly _serviceBrand: undefined;
  constructor() {
    super();
    this.provide(AgentToolContribution, {
      id: IGammaTool,
      ctor: GammaTool,
      options: { name: 'Gamma' },
    });
  }
}

const ICollectionProbe = createDecorator<CollectionProbe>('activationTestCollectionProbe');
class CollectionProbe extends Service {
  declare readonly _serviceBrand: undefined;
  constructor(
    @AgentToolContribution readonly view: CollectionView<AgentToolContribution>,
  ) {
    super();
  }
}

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

function subagentToolContributions(): readonly AgentToolContribution[] {
  const host = createScopedTestHost([], {
    app: (add) => {
      add(
        IFeatureManager,
        new SyncDescriptor(FeatureManagerService, [[SubagentFeature]]),
        ScopeActivation.OnScopeCreated,
        'feature',
      );
    },
  });
  const items = [...collectionViewOf(host.app, AgentToolContribution).items];
  host.dispose();
  return items;
}

describe('AgentToolActivationService', () => {
  let disposables: DisposableStore;
  const profileData: {
    activeToolNames?: readonly string[];
    disallowedTools?: readonly string[];
  } = {};
  const gateData: { disabledTools: readonly string[] } = { disabledTools: [] };
  const environmentChangeEmitter = new Emitter<void>();
  const environmentData = {
    available: true,
    connectable: false,
    capabilities: new Set<EnvironmentCapability>(['fs', 'process']),
  };
  const environmentStub = {
    onDidChange: environmentChangeEmitter.event,
    isAvailable: (required: readonly EnvironmentCapability[] = []) =>
      environmentData.available && required.every((capability) => environmentData.capabilities.has(capability)),
    inspect: () => {
      if (!environmentData.connectable) throw new Error('environment unavailable');
      return { connect: async () => {} } as unknown as Environment;
    },
  };

  function createActivationHost(executor = stubToolExecutorEvents().executor) {
    disposables = new DisposableStore();
    const ix = createServices(disposables, {
      strict: true,
      additionalServices: (reg) => {
        reg.definePartialInstance(IAgentLoopService, {
          data: () => profileData as ProfileData,
        });
        reg.definePartialInstance(IEventBus, {
          subscribe: () => toDisposable(() => {}),
        });
        reg.definePartialInstance(IAgentEnvironmentService, environmentStub);
        reg.defineInstance(ISessionToolPolicyGate, {
          _serviceBrand: undefined,
          get disabledTools() {
            return gateData.disabledTools;
          },
          onDidChange: Event.None as Event<void>,
        } satisfies ISessionToolPolicyGate);
        reg.defineInstance(IAgentStateService, (() => {
          const states = new AgentStateService();
          states.contributeState(toolSelectKey);
          return states;
        })());
        reg.definePartialInstance(IAgentToolPolicyService, {
          isToolActive: (name, source = 'builtin') =>
            isToolActive({ disallowedTools: gateData.disabledTools }, name, source) &&
            (name === SELECT_TOOLS_TOOL_NAME
              ? isToolActive({ disallowedTools: profileData.disallowedTools }, name, source)
              : isToolActive({ tools: profileData.activeToolNames, disallowedTools: profileData.disallowedTools }, name, source)),
          isToolActiveForDisclosure: (name, source = 'builtin') =>
            isToolActive({ disallowedTools: [...gateData.disabledTools, ...(profileData.disallowedTools ?? [])] }, name, source),
        });
        reg.define(IAgentToolRegistryService, AgentToolRegistryService);
        reg.defineInstance(IAgentToolExecutorService, executor);
        reg.define(IAgentToolActivationService, AgentToolActivationService);
        reg.define(IAlphaTool, AlphaTool);
        reg.define(IBetaTool, BetaTool);
        reg.define(IGammaTool, GammaTool);
        reg.define(IAgentStubTool, AgentStubTool);
        reg.define(ISelectToolsStub, SelectToolsStub);
      },
    });
    disposables.add(ix.createInstance(TestContributionAssembly));
    return ix;
  }

  beforeEach(() => {
    contributions = [];
    disposables = new DisposableStore();
    alphaConstructions = 0;
    betaConstructions = 0;
    gammaConstructions = 0;
    environmentData.available = true;
    environmentData.connectable = false;
    environmentData.capabilities.clear();
    environmentData.capabilities.add('fs');
    environmentData.capabilities.add('process');
    delete profileData.activeToolNames;
    delete profileData.disallowedTools;
    gateData.disabledTools = [];
  });

  afterEach(() => {
    disposables.dispose();
  });

  it('keeps an AgentTool unconstructed during scope creation and resolves a real instance', () => {
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: { name: 'Alpha' } });

    const app = createAppScope();
    const session = app.createChild(LifecycleScope.Session, 'session');
    const agent = session.createChild(LifecycleScope.Agent, 'agent', {
      services: (add) => add(IAlphaTool, AlphaTool, ScopeActivation.OnDemand),
    });

    expect(alphaConstructions).toBe(0);
    const tool = agent.accessor.get(IAlphaTool);
    expect(tool).toBeInstanceOf(AlphaTool);
    expect(alphaConstructions).toBe(1);
    app.dispose();
  });

  it('activates every contribution when the profile has no allowlist', async () => {
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: { name: 'Alpha' } });
    contributions.push({ id: IBetaTool, ctor: BetaTool, options: { name: 'Beta' } });
    const ix = createActivationHost();

    await ix.get(IAgentToolActivationService).activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);
  });

  it('registers deprecated contributions only with the executor and disposes them on withdrawal', async () => {
    const executor = stubToolExecutorEvents().executor;
    const registerRetired = vi.spyOn(executor, 'registerRetiredTool');
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: { name: 'Alpha' } });
    contributions.push({ id: IBetaTool, ctor: BetaTool, options: { name: 'Beta', deprecated: true } });
    const ix = createActivationHost(executor);

    await ix.get(IAgentToolActivationService).activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeUndefined();
    expect(registerRetired).toHaveBeenCalledTimes(1);
    expect(registerRetired.mock.calls[0]?.[0]).toBeInstanceOf(BetaTool);
    expect(ix.get(IAgentToolActivationService).activeToolDescriptions().map((tool) => tool.name)).toEqual(['Alpha']);

    contributions.splice(1, 1);
    ix.createInstance(TestContributionAssembly);
    await ix.get(IAgentToolActivationService).activate();
    expect(betaConstructions).toBe(1);
  });

  it('declares the environment requirements used by every static environment-bound tool', () => {
    const requirements = Object.fromEntries(
      [...builtinToolContributions, ...subagentToolContributions()].map((contribution) => [
        contribution.options.name,
        contribution.options.requiredEnvironmentCapabilities,
      ]),
    );

    expect(requirements).toMatchObject({
      Agent: ['process'],
      Read: undefined,
      Write: ['fs'],
      Edit: ['fs'],
      Bash: ['process'],
      Grep: ['fs', 'process'],
      Glob: ['fs', 'process'],
    });
  });

  it('registers contributed tools regardless of environment capabilities', async () => {
    environmentData.capabilities.delete('fs');
    const agentOptions = subagentToolContributions().find((record) => record.options.name === 'Agent')!.options;
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: {
      name: 'Alpha',
      requiredEnvironmentCapabilities: ['fs'],
    } });
    contributions.push({ id: IAgentStubTool, ctor: AgentStubTool, options: agentOptions });
    contributions.push({ id: IGammaTool, ctor: GammaTool, options: { name: 'Gamma' } });
    const ix = createActivationHost();

    await ix.get(IAgentToolActivationService).activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Agent')).toBeInstanceOf(AgentStubTool);
    expect(registry.resolve('Gamma')).toBeInstanceOf(GammaTool);
    expect(alphaConstructions).toBe(1);
  });

  it('keeps Agent registered with the same identity when process availability changes', async () => {
    const agentOptions = subagentToolContributions().find((record) => record.options.name === 'Agent')!.options;
    contributions.push({ id: IAgentStubTool, ctor: AgentStubTool, options: agentOptions });
    const ix = createActivationHost();
    const registry = ix.get(IAgentToolRegistryService);
    await ix.get(IAgentToolActivationService).activate();
    const tool = registry.resolve('Agent');
    expect(tool).toBeInstanceOf(AgentStubTool);

    environmentData.capabilities.delete('process');
    environmentChangeEmitter.fire();
    expect(registry.resolve('Agent')).toBe(tool);

    environmentData.capabilities.add('process');
    environmentChangeEmitter.fire();
    expect(registry.resolve('Agent')).toBe(tool);
  });

  it('freezes environment-bound tool registrations on capability and status changes', async () => {
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: {
      name: 'Alpha',
      requiredEnvironmentCapabilities: ['fs'],
    } });
    contributions.push({ id: IBetaTool, ctor: BetaTool, options: {
      name: 'Beta',
      requiredEnvironmentCapabilities: ['process'],
    } });
    contributions.push({ id: IGammaTool, ctor: GammaTool, options: { name: 'Gamma' } });
    const ix = createActivationHost();
    const registry = ix.get(IAgentToolRegistryService);
    await ix.get(IAgentToolActivationService).activate();
    const before = registry.list();
    const instances = before.map((info) => registry.resolve(info.name));

    environmentData.capabilities.delete('fs');
    environmentChangeEmitter.fire();
    expect(registry.list()).toEqual(before);

    environmentData.available = false;
    environmentChangeEmitter.fire();
    expect(registry.list()).toEqual(before);
    expect(before.every((info, index) => registry.resolve(info.name) === instances[index])).toBe(true);

    environmentData.available = true;
    environmentData.capabilities.add('fs');
    environmentChangeEmitter.fire();
    expect(registry.list()).toEqual(before);
  });

  it('keeps environment-bound tools registered while the environment is unavailable but reconnectable', async () => {
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: {
      name: 'Alpha',
      requiredEnvironmentCapabilities: ['fs'],
    } });
    contributions.push({ id: IBetaTool, ctor: BetaTool, options: {
      name: 'Beta',
      requiredEnvironmentCapabilities: ['process'],
    } });
    contributions.push({ id: IGammaTool, ctor: GammaTool, options: { name: 'Gamma' } });
    environmentData.available = false;
    environmentData.connectable = true;
    const ix = createActivationHost();
    const registry = ix.get(IAgentToolRegistryService);

    await ix.get(IAgentToolActivationService).activate();
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);
    expect(registry.resolve('Gamma')).toBeInstanceOf(GammaTool);

    environmentChangeEmitter.fire();
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);

    environmentData.available = true;
    environmentData.connectable = false;
    environmentChangeEmitter.fire();
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);
  });

  it('keeps conditional tools registered when an environment change preserves their requirements', async () => {
    let available = true;
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: {
      name: 'Alpha',
      requiredEnvironmentCapabilities: ['fs'],
      when: () => available,
    } });
    contributions.push({ id: IGammaTool, ctor: GammaTool, options: {
      name: 'Gamma',
      when: () => available,
    } });
    const ix = createActivationHost();
    const registry = ix.get(IAgentToolRegistryService);
    await ix.get(IAgentToolActivationService).activate();
    const alpha = registry.resolve('Alpha');
    const gamma = registry.resolve('Gamma');
    expect(alpha).toBeInstanceOf(AlphaTool);
    expect(gamma).toBeInstanceOf(GammaTool);

    available = false;
    environmentData.capabilities.delete('process');
    environmentChangeEmitter.fire();

    expect(registry.resolve('Alpha')).toBe(alpha);
    expect(registry.resolve('Gamma')).toBe(gamma);
  });

  it('registers all contributed tools and filters descriptions by the profile allowlist', async () => {
    profileData.activeToolNames = ['Alpha'];
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: { name: 'Alpha' } });
    contributions.push({ id: IBetaTool, ctor: BetaTool, options: { name: 'Beta' } });
    contributions.push({ id: ISelectToolsStub, ctor: SelectToolsStub, options: { name: SELECT_TOOLS_TOOL_NAME } });
    const ix = createActivationHost();

    const activation = ix.get(IAgentToolActivationService);
    await activation.activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);
    expect(registry.resolve(SELECT_TOOLS_TOOL_NAME)).toBeInstanceOf(SelectToolsStub);
    expect(betaConstructions).toBe(1);
    expect(activation.activeToolDescriptions().map((tool) => tool.name)).toEqual([
      'Alpha',
      SELECT_TOOLS_TOOL_NAME,
    ]);
  });

  it('keeps profile-disallowed tools registered while hiding their descriptions', async () => {
    profileData.disallowedTools = ['Beta', SELECT_TOOLS_TOOL_NAME];
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: { name: 'Alpha' } });
    contributions.push({ id: IBetaTool, ctor: BetaTool, options: { name: 'Beta' } });
    contributions.push({ id: ISelectToolsStub, ctor: SelectToolsStub, options: { name: SELECT_TOOLS_TOOL_NAME } });
    const ix = createActivationHost();

    const activation = ix.get(IAgentToolActivationService);
    await activation.activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);
    expect(registry.resolve(SELECT_TOOLS_TOOL_NAME)).toBeInstanceOf(SelectToolsStub);
    expect(betaConstructions).toBe(1);
    expect(activation.activeToolDescriptions().map((tool) => tool.name)).toEqual(['Alpha']);
  });

  it('registers contributions even when their when predicate fails', async () => {
    contributions.push({ id: IGammaTool, ctor: GammaTool, options: { name: 'Gamma', when: () => false } });
    const ix = createActivationHost();

    await ix.get(IAgentToolActivationService).activate();

    expect(ix.get(IAgentToolRegistryService).resolve('Gamma')).toBeInstanceOf(GammaTool);
    expect(gammaConstructions).toBe(1);
  });

  it('keeps workspace-disabled tools registered while hiding their descriptions', async () => {
    gateData.disabledTools = ['Beta'];
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: { name: 'Alpha' } });
    contributions.push({ id: IBetaTool, ctor: BetaTool, options: { name: 'Beta' } });
    const ix = createActivationHost();

    const activation = ix.get(IAgentToolActivationService);
    await activation.activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);
    expect(betaConstructions).toBe(1);
    expect(activation.activeToolDescriptions().map((tool) => tool.name)).toEqual(['Alpha']);
  });

  it('lets the workspace veto win over a profile allowlist in active descriptions', async () => {
    profileData.activeToolNames = ['Alpha', 'Beta'];
    gateData.disabledTools = ['Beta'];
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: { name: 'Alpha' } });
    contributions.push({ id: IBetaTool, ctor: BetaTool, options: { name: 'Beta' } });
    const ix = createActivationHost();

    const activation = ix.get(IAgentToolActivationService);
    await activation.activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);
    expect(activation.activeToolDescriptions().map((tool) => tool.name)).toEqual(['Alpha']);
  });

  it('is idempotent and keeps tool identity across re-activation', async () => {
    profileData.activeToolNames = ['Alpha'];
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: { name: 'Alpha' } });
    contributions.push({ id: IBetaTool, ctor: BetaTool, options: { name: 'Beta' } });
    const ix = createActivationHost();
    const activation = ix.get(IAgentToolActivationService);
    const registry = ix.get(IAgentToolRegistryService);

    await activation.activate();
    const alpha = registry.resolve('Alpha');
    const beta = registry.resolve('Beta');
    expect(alpha).toBeInstanceOf(AlphaTool);
    expect(beta).toBeInstanceOf(BetaTool);

    profileData.activeToolNames = ['Alpha', 'Beta'];
    await activation.activate();

    expect(registry.resolve('Alpha')).toBe(alpha);
    expect(registry.resolve('Beta')).toBe(beta);
    expect(activation.activeToolDescriptions().map((tool) => tool.name)).toEqual(['Alpha', 'Beta']);
  });

  it('describes active registered tools with policy filtering, deferred flags, and cloned parameters', async () => {
    profileData.activeToolNames = ['Beta', 'Alpha', SELECT_TOOLS_TOOL_NAME];
    gateData.disabledTools = ['Alpha'];
    contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: { name: 'Alpha' } });
    contributions.push({ id: IBetaTool, ctor: BetaTool, options: { name: 'Beta', disclosure: 'deferred' } });
    contributions.push({ id: ISelectToolsStub, ctor: SelectToolsStub, options: { name: SELECT_TOOLS_TOOL_NAME } });
    const ix = createActivationHost();
    const activation = ix.get(IAgentToolActivationService);
    await activation.activate();

    const described = activation.activeToolDescriptions();
    expect(described.map((tool) => tool.name)).toEqual(['Beta', SELECT_TOOLS_TOOL_NAME]);
    expect(described[0]).toMatchObject({ name: 'Beta', description: 'stub', deferred: true });
    const betaParameters = described[0]!.parameters as Record<string, unknown>;
    betaParameters['injected'] = true;
    expect(ix.get(IAgentToolRegistryService).resolve('Beta')?.parameters).toEqual({});
  });

  it('derives active descriptions from the replayed initial catalog when present', () => {
    const ix = createActivationHost();
    const states = ix.get(IAgentStateService);
    states.set(toolSelectKey, {
      initial: [{
        name: 'Alpha',
        description: 'persisted v1',
        parameters: { type: 'object', properties: { q: { type: 'string' } } },
        source: 'mcp',
        disclosure: 'deferred',
        origin: 'initial',
      }],
      current: [],
      changes: [],
    });
    ix.get(IAgentToolRegistryService).register(new AlphaTool(), { source: 'mcp', disclosure: 'inline' });

    expect(ix.get(IAgentToolActivationService).activeToolDescriptions()).toEqual([{
      name: 'Alpha',
      description: 'persisted v1',
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
      deferred: true,
    }]);
  });

  describe('collection fold (scoped tree)', () => {
    function foldAppServices(add: ScopedServiceAdder): void {
      add(IBuiltinToolAssemblyService, new SyncDescriptor(BuiltinToolAssemblyService, [contributions]), ScopeActivation.OnScopeCreated, 'toolRegistry');
      add(ICollectionProbe, CollectionProbe, ScopeActivation.OnDemand, 'toolActivation');
    }

    function foldAgentServices(add: ScopedServiceAdder): void {
      add(IAgentToolRegistryService, AgentToolRegistryService, ScopeActivation.OnScopeCreated, 'toolRegistry');
      add(IAgentToolActivationService, AgentToolActivationService, ScopeActivation.OnScopeCreated, 'toolActivation');
      add(IDynamicToolProvider, DynamicToolProvider, ScopeActivation.OnDemand, 'toolActivation');
      for (const { id, ctor, options } of contributions) {
        add(id, ctor, ScopeActivation.OnDemand, options.domain ?? 'unknown');
      }
    }

    function agentSeeds(extra: ScopeSeed = []): ScopeSeed {
      return [
        [IAgentLoopService, { data: () => profileData as ProfileData }],
        [IEventBus, { subscribe: () => toDisposable(() => {}) }],
        [IAgentEnvironmentService, { _serviceBrand: undefined, ...environmentStub }],
        [IAgentToolExecutorService, stubToolExecutorEvents().executor],
        [IAgentStateService, (() => {
          const states = new AgentStateService();
          states.contributeState(toolSelectKey);
          return states;
        })()],
        [IAgentToolPolicyService, {
          isToolActive: (name: string, source = 'builtin' as const) =>
            isToolActive({ disallowedTools: gateData.disabledTools }, name, source) &&
            (name === SELECT_TOOLS_TOOL_NAME
              ? isToolActive({ disallowedTools: profileData.disallowedTools }, name, source)
              : isToolActive({ tools: profileData.activeToolNames, disallowedTools: profileData.disallowedTools }, name, source)),
          isToolActiveForDisclosure: (name: string, source = 'builtin' as const) =>
            isToolActive({ disallowedTools: [...gateData.disabledTools, ...(profileData.disallowedTools ?? [])] }, name, source),
        }],
        ...extra,
      ];
    }

    function createScopeTree(agentExtra: ScopeSeed = []) {
      const app = createAppScope({ services: foldAppServices });
      const session = app.createChild(LifecycleScope.Session, 'session', {
        seeds: [
          [
            ISessionToolPolicyGate,
            {
              _serviceBrand: undefined,
              get disabledTools() {
                return gateData.disabledTools;
              },
              onDidChange: Event.None as Event<void>,
            } satisfies ISessionToolPolicyGate,
          ],
        ],
      });
      const agent = session.createChild(LifecycleScope.Agent, 'agent', {
        services: foldAgentServices,
        seeds: agentSeeds(agentExtra),
      });
      return { app, session, agent };
    }

    it('activates the built-in records provided once at App scope, in every agent scope', async () => {
      contributions.push({ id: IAlphaTool, ctor: AlphaTool, options: { name: 'Alpha' } });
      contributions.push({ id: IBetaTool, ctor: BetaTool, options: { name: 'Beta' } });
      const { app, session, agent } = createScopeTree();
      expect(alphaConstructions).toBe(1);

      await agent.accessor.get(IAgentToolActivationService).activate();
      expect(alphaConstructions).toBe(1);
      const registry = agent.accessor.get(IAgentToolRegistryService);
      expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
      expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);

      const agent2 = session.createChild(LifecycleScope.Agent, 'agent-2', {
        services: foldAgentServices,
        seeds: agentSeeds(),
      });
      await agent2.accessor.get(IAgentToolActivationService).activate();
      expect(agent2.accessor.get(IAgentToolRegistryService).resolve('Alpha')).toBeInstanceOf(
        AlphaTool,
      );
      app.dispose();
    });

    it('folds a unit-provided record incrementally and withdraws it when the provider dies', async () => {
      const { app, agent } = createScopeTree([[IGammaTool, new SyncDescriptor(GammaTool, [])]]);
      const registry = agent.accessor.get(IAgentToolRegistryService);
      const activation = agent.accessor.get(IAgentToolActivationService);

      await activation.activate();
      expect(registry.resolve('Gamma')).toBeUndefined();
      expect(gammaConstructions).toBe(0);

      const provider = agent.accessor.get(IDynamicToolProvider);
      expect(registry.resolve('Gamma')).toBeInstanceOf(GammaTool);
      expect(gammaConstructions).toBe(1);

      provider.dispose();
      expect(registry.resolve('Gamma')).toBeUndefined();
      await activation.activate();
      expect(registry.resolve('Gamma')).toBeUndefined();
      app.dispose();
    });

    it('feeds every built-in contribution through the App-scope assembly unchanged', async () => {
      expect(builtinToolContributions).toHaveLength(6);
      contributions.push(...builtinToolContributions);
      profileData.activeToolNames = [];
      const { app, agent } = createScopeTree(
        builtinToolContributions.map((record) => [record.id, new StubTool(record.options.name)]),
      );

      const probe = app.accessor.get(ICollectionProbe);
      expect(probe.view.items).toHaveLength(builtinToolContributions.length);
      const seenByName = new Map(probe.view.items.map((r) => [r.options.name, r] as const));
      for (const contribution of builtinToolContributions) {
        const seen = seenByName.get(contribution.options.name);
        expect(seen?.id).toBe(contribution.id);
        expect(seen?.ctor).toBe(contribution.ctor);
        expect(seen?.options).toBe(contribution.options);
      }

      const activation = agent.accessor.get(IAgentToolActivationService);
      await activation.activate();
      const registered = agent.accessor.get(IAgentToolRegistryService).list();
      expect(registered.map((tool) => tool.name).toSorted()).toEqual(
        builtinToolContributions.map((record) => record.options.name).toSorted(),
      );
      expect(activation.activeToolDescriptions()).toEqual([]);
      app.dispose();
    });

    it('keeps flag-conditional contributions registered while flags change', async () => {
      let flagEnabled = false;
      const flagChangeEmitter = new Emitter<void>();
      contributions.push({ id: IGammaTool, ctor: GammaTool, options: {
        name: 'Gamma',
        when: (accessor) => accessor.get(IFlagService).enabled('wait_for'),
      } });

      const app = createAppScope({
        services: foldAppServices,
        seeds: [
          [
            IFlagService,
            {
              _serviceBrand: undefined,
              onDidChangeFlags: flagChangeEmitter.event,
              enabled: (id: string) => id === 'wait_for' && flagEnabled,
            } as unknown as IFlagService,
          ],
        ],
      });
      const session = app.createChild(LifecycleScope.Session, 'session', {
        seeds: [
          [
            ISessionToolPolicyGate,
            {
              _serviceBrand: undefined,
              get disabledTools() {
                return gateData.disabledTools;
              },
              onDidChange: Event.None as Event<void>,
            } satisfies ISessionToolPolicyGate,
          ],
        ],
      });
      const agent = session.createChild(LifecycleScope.Agent, 'agent', {
        services: foldAgentServices,
        seeds: agentSeeds(),
      });

      const registry = agent.accessor.get(IAgentToolRegistryService);
      await agent.accessor.get(IAgentToolActivationService).activate();
      const gamma = registry.resolve('Gamma');
      expect(gamma).toBeInstanceOf(GammaTool);

      flagEnabled = true;
      flagChangeEmitter.fire();
      expect(registry.resolve('Gamma')).toBe(gamma);

      flagEnabled = false;
      flagChangeEmitter.fire();
      expect(registry.resolve('Gamma')).toBe(gamma);
      expect(gammaConstructions).toBe(1);

      flagChangeEmitter.dispose();
      app.dispose();
    });
  });
});
