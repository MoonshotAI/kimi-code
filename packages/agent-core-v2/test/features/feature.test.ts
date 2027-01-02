import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
    type CollectionToken,
    type CollectionView,
} from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeUnits, type ServiceClassRecipe } from '#/_base/di/fiber';
import { createDecorator, ScopeActivation } from '#/_base/di/instantiation';
import { type InstantiationService } from '#/_base/di/instantiationService';
import {
    type Scope,
} from '#/_base/di/scope';
import { Service } from '#/_base/di/service';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { AgentProfileContribution } from '#/features/agentProfile/catalog/agentProfileContribution';
import { ConfigSectionContribution } from '#/app/config/configSectionContributions';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import {
    AgentModel,
    AgentModelContribution,
    defineAgentModel,
    SessionModelContribution,
    type SessionModelDefinition,
} from '#/state/agentModel';
import type { NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import type { ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';

function featureTestServices(...features: ServiceClassRecipe[]): ScopedTestServices {
  return {
    app: (add) => {
      add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [features]), ScopeActivation.OnScopeCreated, 'feature');
    },
  };
}

interface IGreeter {
  readonly _serviceBrand: undefined;
  greet(): string;
}
const IGreeter = createDecorator<IGreeter>('test-feature-greeter');

class GreeterService extends Service implements IGreeter {
  declare readonly _serviceBrand: undefined;
  greet(): string {
    return 'hi';
  }
}

interface ITestTool extends NativeAgentTool {}
const ITestTool = createDecorator<ITestTool>('test-feature-tool');

class TestTool implements ITestTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'TestTool';
  readonly description = 'test tool';
  readonly parameters = {};

  prepare(): ToolPreparation<AgentToolPrepared> {
    return { type: 'execute', prepared: { approvalRule: this.name } };
  }

  execute(): ToolReturn {
    return textToolReturn('');
  }
}

const TestConfigSchema = {
  '~standard': {
    validate: (value: unknown) => ({ value }),
  },
} as never;

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('Feature — built-in capability assembly (src/features)', () => {
  it('assembles a registered feature and materializes its contributions per Agent scope', async () => {
    const disposed: string[] = [];

    class TestFeature extends Feature {
      static override readonly name = 'test-feature';

      constructor() {
        super();
        this.contributeConfig('testFeatureSection', TestConfigSchema, { defaultValue: false });
        this.contributeAgentService(IGreeter, GreeterService);
        this.contributeTool(ITestTool, TestTool, { name: 'TestTool' });
        this.contributeProfiles([{ name: 'test-profile' } as never]);
        this.onDispose(() => disposed.push('test-feature'));
      }
    }
    const host = createScopedTestHost([], featureTestServices(TestFeature));
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units()).toHaveLength(1);
    expect(manager.units()[0]!.name).toBe('test-feature');

    const configView = collectionViewOf(host.app, ConfigSectionContribution);
    expect(configView.items.map((item) => item.domain)).toContain('testFeatureSection');

    const profileView = collectionViewOf(host.app, AgentProfileContribution);
    expect(profileView.items).toHaveLength(1);
    expect(profileView.items[0]!.sourceId).toBe('feature:test-feature');

    const agentOne = host.child(LifecycleScope.Agent, 'agent-1');
    const agentTwo = host.child(LifecycleScope.Agent, 'agent-2');
    expect(agentOne.accessor.get(IGreeter).greet()).toBe('hi');
    expect(agentTwo.accessor.get(IGreeter).greet()).toBe('hi');
    expect(agentOne.accessor.get(IGreeter)).not.toBe(agentTwo.accessor.get(IGreeter));

    const toolView = collectionViewOf(agentOne, AgentToolContribution);
    expect(toolView.items).toHaveLength(1);
    expect(toolView.items[0]!.options.name).toBe('TestTool');
    expect(agentOne.accessor.get(ITestTool).name).toBe('TestTool');

    await manager.unprovideUnit('test-feature');
    await host.app.instantiation.cascade.whenIdle();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(manager.units()).toHaveLength(0);
    expect(disposed).toEqual(['test-feature']);
    expect(configView.items.map((item) => item.domain)).not.toContain('testFeatureSection');
    expect(profileView.items).toHaveLength(0);
    expect(toolView.items).toHaveLength(0);
    expect(() => agentOne.accessor.get(IGreeter)).toThrow();
    expect(() => agentOne.accessor.get(ITestTool)).toThrow();

    host.dispose();
  });

  it('registers model definitions and retracts them on unload', async () => {
    const sessionModel: SessionModelDefinition<number> = {
      id: 'test-feature.session-model',
      state: { initial: () => 0, schema: z.custom<number>() },
      events: [],
      undoable: false,
    };
    const agentModel = defineAgentModel({
      id: 'test-feature.agent-model',
      model: class extends AgentModel<number> {},
      state: { initial: () => 0, schema: z.custom<number>() },
      events: [],
    });
    class DomainFeature extends Feature {
      static override readonly name = 'domain-definitions';

      constructor() {
        super();
        this.contributeSessionModel(sessionModel);
        this.contributeAgentModel(agentModel);
      }
    }
    class ReplacementFeature extends Feature {
      static override readonly name = 'replacement-definitions';

      constructor() {
        super();
        this.contributeAgentModel(agentModel);
      }
    }
    const host = createScopedTestHost([], featureTestServices(DomainFeature));
    const manager = host.app.accessor.get(IFeatureManager);
    const views = [
      collectionViewOf(host.app, SessionModelContribution),
      collectionViewOf(host.app, AgentModelContribution),
    ];
    expect(views.map((view) => view.items)).toEqual([
      [sessionModel],
      [agentModel],
    ]);
    expect(() => manager.provideUnit(ReplacementFeature)).toThrow(
      "Agent model 'test-feature.agent-model' already has an active provider",
    );

    await manager.unprovideUnit('domain-definitions');
    await host.app.instantiation.cascade.whenIdle();
    expect(views.every((view) => view.items.length === 0)).toBe(true);
    expect(() => manager.provideUnit(ReplacementFeature)).not.toThrow();
    host.dispose();
  });

  it('rejects duplicate service contributions until the provider unloads', async () => {
    class FirstFeature extends Feature {
      static override readonly name = 'first-feature';

      constructor() {
        super();
        this.contributeAgentService(IGreeter, GreeterService);
      }
    }
    class SecondFeature extends Feature {
      static override readonly name = 'second-feature';

      constructor() {
        super();
        this.contributeAgentService(IGreeter, GreeterService);
      }
    }
    const host = createScopedTestHost([], featureTestServices(FirstFeature));
    const manager = host.app.accessor.get(IFeatureManager);
    const agent = host.child(LifecycleScope.Agent, 'agent-1');
    const original = agent.accessor.get(IGreeter);
    expect(() => manager.provideUnit(SecondFeature)).toThrow(
      /Service test-feature-greeter is already contributed at scope agent/,
    );
    expect(manager.units().map((unit) => unit.name)).toEqual(['first-feature']);
    expect(
      manager
        .contributedServices()
        .filter((entry) => entry.scope === LifecycleScope.Agent && entry.id === IGreeter),
    ).toHaveLength(1);
    expect(collectionViewOf(host.app, ScopeUnits(LifecycleScope.Agent)).items).toHaveLength(1);
    expect(agent.accessor.get(IGreeter)).toBe(original);

    await manager.unprovideUnit('first-feature');
    await host.app.instantiation.cascade.whenIdle();
    expect(() => manager.provideUnit(SecondFeature)).not.toThrow();
    expect(manager.units().map((unit) => unit.name)).toEqual(['second-feature']);
    expect(agent.accessor.get(IGreeter).greet()).toBe('hi');

    host.dispose();
  });

  it('isolates equal service contributions between App roots', async () => {
    class SharedFeature extends Feature {
      static override readonly name = 'shared-feature';

      constructor() {
        super();
        this.contributeAgentService(IGreeter, GreeterService);
      }
    }
    const first = createScopedTestHost([], featureTestServices(SharedFeature));
    const second = createScopedTestHost([], featureTestServices(SharedFeature));
    const firstManager = first.app.accessor.get(IFeatureManager);
    const secondManager = second.app.accessor.get(IFeatureManager);
    const firstAgent = first.child(LifecycleScope.Agent, 'agent-1');
    const secondAgent = second.child(LifecycleScope.Agent, 'agent-1');
    expect(firstManager.contributedServices()).toHaveLength(1);
    expect(secondManager.contributedServices()).toHaveLength(1);
    expect(firstAgent.accessor.get(IGreeter)).not.toBe(secondAgent.accessor.get(IGreeter));

    await firstManager.unprovideUnit('shared-feature');
    await first.app.instantiation.cascade.whenIdle();
    expect(firstManager.contributedServices()).toHaveLength(0);
    expect(secondManager.contributedServices()).toHaveLength(1);
    expect(() => firstAgent.accessor.get(IGreeter)).toThrow();
    expect(secondAgent.accessor.get(IGreeter).greet()).toBe('hi');

    first.dispose();
    second.dispose();
  });

  it('passes SyncDescriptor static arguments ahead of injected dependencies through contributeService', () => {
    interface IWidget {
      readonly label: string;
    }
    const IWidget = createDecorator<IWidget>('test-feature-widget');
    class WidgetService implements IWidget {
      readonly label: string;
      constructor(prefix: string, @IGreeter greeter: IGreeter) {
        this.label = `${prefix}:${greeter.greet()}`;
      }
    }
    class WidgetFeature extends Feature {
      static override readonly name = 'widget-feature';

      constructor() {
        super();
        this.contributeAgentService(IGreeter, GreeterService);
        this.contributeAgentService(IWidget, new SyncDescriptor(WidgetService, ['custom']));
      }
    }

    const host = createScopedTestHost([], featureTestServices(WidgetFeature));
    const agent = host.child(LifecycleScope.Agent, 'agent-1');
    expect(agent.accessor.get(IWidget).label).toBe('custom:hi');
    host.dispose();
  });

  it('materializes a per-scope class recipe contributed through contribute()', () => {
    class SoloAgentUnit extends Service {
      static override readonly name = 'solo-feature/agent';

      constructor() {
        super();
        this.provide(IGreeter, GreeterService);
      }
    }
    class SoloFeature extends Feature {
      static override readonly name = 'solo-feature';

      constructor() {
        super();
        this.contribute(ScopeUnits(LifecycleScope.Agent), SoloAgentUnit);
      }
    }
    const host = createScopedTestHost([], featureTestServices(SoloFeature));
    const agent = host.child(LifecycleScope.Agent, 'agent-1');
    expect(agent.accessor.get(IGreeter).greet()).toBe('hi');
    host.dispose();
  });
});
