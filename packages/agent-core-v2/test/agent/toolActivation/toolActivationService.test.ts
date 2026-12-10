import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DisposableStore, toDisposable } from '#/_base/di/lifecycle';
import { type CollectionView } from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { createDecorator } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { LifecycleScope } from '#/app/scopes';
import {
  ScopeActivation,
  _clearScopedRegistryForTests,
  createAppScope,
  registerScopedService,
  type ScopeSeed,
} from '#/_base/di/scope';
import { createServices } from '#/_base/di/test';
import { IEventBus } from '#/app/event/eventBus';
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
import {
  _clearAgentToolContributionsForTests,
  AgentToolContribution,
  getAgentToolContributions,
  registerAgentToolService,
} from '#/agent/toolRegistry/toolContribution';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { SELECT_TOOLS_TOOL_NAME } from '#/features/toolSelect/toolSelect';
import { toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { ISessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGate';
import type { Environment, EnvironmentCapability } from '#/environment/environment';
import type { AgentTool, ToolExecution } from '#/tool/toolContract';
import '#/agent/tools/agent/agentTool';
import '#/agent/tools/edit/editTool';
import '#/agent/tools/os/bash/bashTool';
import '#/agent/tools/os/glob/globTool';
import '#/agent/tools/os/grep/grepTool';
import '#/agent/tools/os/read/readTool';
import '#/agent/tools/os/write/writeTool';
import '#/features/skill/tools/skillTool';
import '#/agent/tools/task/task-list/taskListTool';
import '#/agent/tools/task/task-output/taskOutputTool';
import '#/agent/tools/task/task-stop/taskStopTool';
import '#/features/todo/tools/todo-list/todoListTool';

class StubTool implements AgentTool {
  declare readonly _serviceBrand: undefined;
  readonly description = 'stub';
  readonly parameters: Record<string, unknown> = {};
  constructor(readonly name: string) {}
  resolveExecution(): ToolExecution {
    return { isError: true, output: 'stub' };
  }
}

const IAlphaTool = createDecorator<AgentTool>('activationTestAlphaTool');
const IBetaTool = createDecorator<AgentTool>('activationTestBetaTool');
const IGammaTool = createDecorator<AgentTool>('activationTestGammaTool');
const IAgentStubTool = createDecorator<AgentTool>('activationTestAgentTool');
const ISelectToolsStub = createDecorator<AgentTool>('activationTestSelectToolsStub');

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

class TestContributionAssembly extends Service {
  constructor() {
    super();
    for (const record of getAgentToolContributions()) {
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

describe('AgentToolActivationService', () => {
  let savedContributions: readonly AgentToolContribution[];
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

  function createActivationHost() {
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
    savedContributions = [...getAgentToolContributions()];
    disposables = new DisposableStore();
    alphaConstructions = 0;
    betaConstructions = 0;
    gammaConstructions = 0;
    environmentData.available = true;
    environmentData.connectable = false;
    environmentData.capabilities.clear();
    environmentData.capabilities.add('fs');
    environmentData.capabilities.add('process');
    _clearScopedRegistryForTests();
    _clearAgentToolContributionsForTests();
    delete profileData.activeToolNames;
    delete profileData.disallowedTools;
    gateData.disabledTools = [];
  });

  afterEach(() => {
    disposables.dispose();
    _clearScopedRegistryForTests();
    _clearAgentToolContributionsForTests();
    for (const contribution of savedContributions) {
      registerAgentToolService(contribution.id, contribution.ctor, contribution.options);
    }
  });

  it('keeps an AgentTool unconstructed during scope creation and resolves a real instance', () => {
    _clearScopedRegistryForTests();
    registerAgentToolService(IAlphaTool, AlphaTool, { name: 'Alpha' });

    const app = createAppScope();
    const session = app.createChild(LifecycleScope.Session, 'session');
    const agent = session.createChild(LifecycleScope.Agent, 'agent');

    expect(alphaConstructions).toBe(0);
    const tool = agent.accessor.get(IAlphaTool);
    expect(tool).toBeInstanceOf(AlphaTool);
    expect(alphaConstructions).toBe(1);
    app.dispose();
  });

  it('activates every contribution when the profile has no allowlist', async () => {
    registerAgentToolService(IAlphaTool, AlphaTool, { name: 'Alpha' });
    registerAgentToolService(IBetaTool, BetaTool, { name: 'Beta' });
    const ix = createActivationHost();

    await ix.get(IAgentToolActivationService).activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);
  });

  it('declares the environment requirements used by every static environment-bound tool', () => {
    const requirements = Object.fromEntries(
      savedContributions.map((contribution) => [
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

  it('keeps Agent and environment-independent tools on a process-only environment', async () => {
    environmentData.capabilities.delete('fs');
    const agentOptions = savedContributions.find((record) => record.options.name === 'Agent')!.options;
    registerAgentToolService(IAlphaTool, AlphaTool, {
      name: 'Alpha',
      requiredEnvironmentCapabilities: ['fs'],
    });
    registerAgentToolService(IAgentStubTool, AgentStubTool, agentOptions);
    registerAgentToolService(IGammaTool, GammaTool, { name: 'Gamma' });
    const ix = createActivationHost();

    await ix.get(IAgentToolActivationService).activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeUndefined();
    expect(registry.resolve('Agent')).toBeInstanceOf(AgentStubTool);
    expect(registry.resolve('Gamma')).toBeInstanceOf(GammaTool);
    expect(alphaConstructions).toBe(0);
  });

  it('keeps Agent registered with the same identity when process availability changes', async () => {
    const agentOptions = savedContributions.find((record) => record.options.name === 'Agent')!.options;
    registerAgentToolService(IAgentStubTool, AgentStubTool, agentOptions);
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
    registerAgentToolService(IAlphaTool, AlphaTool, {
      name: 'Alpha',
      requiredEnvironmentCapabilities: ['fs'],
    });
    registerAgentToolService(IBetaTool, BetaTool, {
      name: 'Beta',
      requiredEnvironmentCapabilities: ['process'],
    });
    registerAgentToolService(IGammaTool, GammaTool, { name: 'Gamma' });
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
    registerAgentToolService(IAlphaTool, AlphaTool, {
      name: 'Alpha',
      requiredEnvironmentCapabilities: ['fs'],
    });
    registerAgentToolService(IBetaTool, BetaTool, {
      name: 'Beta',
      requiredEnvironmentCapabilities: ['process'],
    });
    registerAgentToolService(IGammaTool, GammaTool, { name: 'Gamma' });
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
    registerAgentToolService(IAlphaTool, AlphaTool, {
      name: 'Alpha',
      requiredEnvironmentCapabilities: ['fs'],
      when: () => available,
    });
    registerAgentToolService(IGammaTool, GammaTool, {
      name: 'Gamma',
      when: () => available,
    });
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

  it('activates only the tools allowed by the profile allowlist', async () => {
    profileData.activeToolNames = ['Alpha'];
    registerAgentToolService(IAlphaTool, AlphaTool, { name: 'Alpha' });
    registerAgentToolService(IBetaTool, BetaTool, { name: 'Beta' });
    registerAgentToolService(ISelectToolsStub, SelectToolsStub, { name: SELECT_TOOLS_TOOL_NAME });
    const ix = createActivationHost();

    await ix.get(IAgentToolActivationService).activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeUndefined();
    expect(registry.resolve(SELECT_TOOLS_TOOL_NAME)).toBeInstanceOf(SelectToolsStub);
    expect(betaConstructions).toBe(0);
  });

  it('honors the profile disallowedTools', async () => {
    profileData.disallowedTools = ['Beta', SELECT_TOOLS_TOOL_NAME];
    registerAgentToolService(IAlphaTool, AlphaTool, { name: 'Alpha' });
    registerAgentToolService(IBetaTool, BetaTool, { name: 'Beta' });
    registerAgentToolService(ISelectToolsStub, SelectToolsStub, { name: SELECT_TOOLS_TOOL_NAME });
    const ix = createActivationHost();

    await ix.get(IAgentToolActivationService).activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeUndefined();
    expect(registry.resolve(SELECT_TOOLS_TOOL_NAME)).toBeUndefined();
    expect(betaConstructions).toBe(0);
  });

  it('skips contributions whose when predicate fails', async () => {
    registerAgentToolService(IGammaTool, GammaTool, { name: 'Gamma', when: () => false });
    const ix = createActivationHost();

    await ix.get(IAgentToolActivationService).activate();

    expect(ix.get(IAgentToolRegistryService).resolve('Gamma')).toBeUndefined();
    expect(gammaConstructions).toBe(0);
  });

  it('honors the workspace tool-policy veto before the profile', async () => {
    gateData.disabledTools = ['Beta'];
    registerAgentToolService(IAlphaTool, AlphaTool, { name: 'Alpha' });
    registerAgentToolService(IBetaTool, BetaTool, { name: 'Beta' });
    const ix = createActivationHost();

    await ix.get(IAgentToolActivationService).activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeUndefined();
    expect(registry.list().map((t) => t.name)).not.toContain('Beta');
    expect(betaConstructions).toBe(0);
  });

  it('lets the workspace veto win over a profile allowlist', async () => {
    profileData.activeToolNames = ['Alpha', 'Beta'];
    gateData.disabledTools = ['Beta'];
    registerAgentToolService(IAlphaTool, AlphaTool, { name: 'Alpha' });
    registerAgentToolService(IBetaTool, BetaTool, { name: 'Beta' });
    const ix = createActivationHost();

    await ix.get(IAgentToolActivationService).activate();

    const registry = ix.get(IAgentToolRegistryService);
    expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeUndefined();
  });

  it('is idempotent and picks up newly allowed tools on re-activation', async () => {
    profileData.activeToolNames = ['Alpha'];
    registerAgentToolService(IAlphaTool, AlphaTool, { name: 'Alpha' });
    registerAgentToolService(IBetaTool, BetaTool, { name: 'Beta' });
    const ix = createActivationHost();
    const activation = ix.get(IAgentToolActivationService);
    const registry = ix.get(IAgentToolRegistryService);

    await activation.activate();
    const alpha = registry.resolve('Alpha');
    expect(alpha).toBeInstanceOf(AlphaTool);
    expect(registry.resolve('Beta')).toBeUndefined();

    profileData.activeToolNames = ['Alpha', 'Beta'];
    await activation.activate();

    expect(registry.resolve('Alpha')).toBe(alpha);
    expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);
  });

  it('describes active registered tools with policy filtering, deferred flags, and cloned parameters', async () => {
    profileData.activeToolNames = ['Beta', 'Alpha', SELECT_TOOLS_TOOL_NAME];
    gateData.disabledTools = ['Alpha'];
    registerAgentToolService(IAlphaTool, AlphaTool, { name: 'Alpha' });
    registerAgentToolService(IBetaTool, BetaTool, { name: 'Beta', disclosure: 'deferred' });
    registerAgentToolService(ISelectToolsStub, SelectToolsStub, { name: SELECT_TOOLS_TOOL_NAME });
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
    beforeEach(() => {
      _clearScopedRegistryForTests();
      registerScopedService(
        LifecycleScope.App,
        IBuiltinToolAssemblyService,
        BuiltinToolAssemblyService,
        ScopeActivation.OnScopeCreated,
        'toolRegistry',
      );
      registerScopedService(
        LifecycleScope.App,
        ICollectionProbe,
        CollectionProbe,
        ScopeActivation.OnDemand,
        'toolActivation',
      );
      registerScopedService(
        LifecycleScope.Agent,
        IAgentToolRegistryService,
        AgentToolRegistryService,
        ScopeActivation.OnScopeCreated,
        'toolRegistry',
      );
      registerScopedService(
        LifecycleScope.Agent,
        IAgentToolActivationService,
        AgentToolActivationService,
        ScopeActivation.OnScopeCreated,
        'toolActivation',
      );
      registerScopedService(
        LifecycleScope.Agent,
        IDynamicToolProvider,
        DynamicToolProvider,
        ScopeActivation.OnDemand,
        'toolActivation',
      );
    });

    function agentSeeds(extra: ScopeSeed = []): ScopeSeed {
      return [
        [IAgentLoopService, { data: () => profileData as ProfileData }],
        [IEventBus, { subscribe: () => toDisposable(() => {}) }],
        [IAgentEnvironmentService, { _serviceBrand: undefined, ...environmentStub }],
        [IAgentStateService, new AgentStateService()],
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
      const app = createAppScope();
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
        seeds: agentSeeds(agentExtra),
      });
      return { app, session, agent };
    }

    it('activates the built-in records provided once at App scope, in every agent scope', async () => {
      registerAgentToolService(IAlphaTool, AlphaTool, { name: 'Alpha' });
      registerAgentToolService(IBetaTool, BetaTool, { name: 'Beta' });
      const { app, session, agent } = createScopeTree();
      expect(alphaConstructions).toBe(0);

      await agent.accessor.get(IAgentToolActivationService).activate();
      const registry = agent.accessor.get(IAgentToolRegistryService);
      expect(registry.resolve('Alpha')).toBeInstanceOf(AlphaTool);
      expect(registry.resolve('Beta')).toBeInstanceOf(BetaTool);

      const agent2 = session.createChild(LifecycleScope.Agent, 'agent-2', {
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
      expect(savedContributions).toHaveLength(10);
      for (const contribution of savedContributions) {
        registerAgentToolService(contribution.id, contribution.ctor, contribution.options);
      }
      profileData.activeToolNames = [];
      const { app, agent } = createScopeTree();

      const probe = app.accessor.get(ICollectionProbe);
      expect(probe.view.items).toHaveLength(savedContributions.length);
      const seenByName = new Map(probe.view.items.map((r) => [r.options.name, r] as const));
      for (const contribution of savedContributions) {
        const seen = seenByName.get(contribution.options.name);
        expect(seen?.id).toBe(contribution.id);
        expect(seen?.ctor).toBe(contribution.ctor);
        expect(seen?.options).toBe(contribution.options);
      }

      await agent.accessor.get(IAgentToolActivationService).activate();
      const registered = agent.accessor.get(IAgentToolRegistryService).list();
      expect(registered).toEqual([]);
      app.dispose();
    });

    it('dynamically registers and unregisters reconcileOnFlagChange contributions when flags change', async () => {
      let flagEnabled = false;
      const flagChangeEmitter = new Emitter<void>();
      registerAgentToolService(IGammaTool, GammaTool, {
        name: 'Gamma',
        when: (accessor) => accessor.get(IFlagService).enabled('wait_for'),
        reconcileOnFlagChange: true,
      });

      const app = createAppScope({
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
        seeds: agentSeeds(),
      });

      const registry = agent.accessor.get(IAgentToolRegistryService);
      await agent.accessor.get(IAgentToolActivationService).activate();
      expect(registry.resolve('Gamma')).toBeUndefined();

      flagEnabled = true;
      flagChangeEmitter.fire();
      expect(registry.resolve('Gamma')).toBeInstanceOf(GammaTool);

      flagEnabled = false;
      flagChangeEmitter.fire();
      expect(registry.resolve('Gamma')).toBeUndefined();
      expect(registry.list().map((tool) => tool.name)).not.toContain('Gamma');

      flagEnabled = true;
      flagChangeEmitter.fire();
      expect(registry.resolve('Gamma')).toBeInstanceOf(GammaTool);

      flagChangeEmitter.dispose();
      app.dispose();
    });
  });
});
