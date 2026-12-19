import { describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { createDecorator } from '#/_base/di/instantiation';
import { collectModules, type CompositionModule } from '#/app/composition/module';
import { LifecycleScope } from '#/app/scopes';
import {
  ScopeActivation,
  collectScopedServices,
  createAppScope,
} from '#/_base/di/scope';

interface IApp {
  tag: 'app' | 'override';
}
interface ISession {
  tag: 'session';
}
interface IAgent {
  tag: 'agent';
}

const IApp = createDecorator<IApp>('scoped-app');
const ISession = createDecorator<ISession>('scoped-session');
const IAgent = createDecorator<IAgent>('scoped-agent');

class AppSvc implements IApp {
  tag = 'app' as const;
}
class OverrideAppSvc implements IApp {
  tag = 'override' as const;
}
class SessionSvc implements ISession {
  tag = 'session' as const;
}
class AgentSvc implements IAgent {
  tag = 'agent' as const;
}

describe('collectScopedServices / ScopeOptions.services', () => {
  it('uses stable activation values', () => {
    expect(ScopeActivation.OnScopeCreated).toBe(0);
    expect(ScopeActivation.OnDemand).toBe(1);
  });

  it('collects entries with their scope, domain and activation', () => {
    const appEntries = collectScopedServices(LifecycleScope.App, (add) => {
      add(IApp, AppSvc, ScopeActivation.OnDemand, 'app-domain');
    });
    const sessionEntries = collectScopedServices(LifecycleScope.Session, (add) => {
      add(ISession, SessionSvc, ScopeActivation.OnDemand, 'session-domain');
    });
    const agentEntries = collectScopedServices(LifecycleScope.Agent, (add) => {
      add(IAgent, AgentSvc, ScopeActivation.OnScopeCreated, 'agent-domain');
    });

    expect(appEntries.map((e) => e.id)).toEqual([IApp]);
    expect(sessionEntries.map((e) => e.id)).toEqual([ISession]);
    expect(agentEntries.map((e) => e.id)).toEqual([IAgent]);
    expect(sessionEntries[0]?.scope).toBe(LifecycleScope.Session);
    expect(sessionEntries[0]?.domain).toBe('session-domain');
    expect(sessionEntries[0]?.activation).toBe(ScopeActivation.OnDemand);
    expect(agentEntries[0]?.domain).toBe('agent-domain');
    expect(agentEntries[0]?.activation).toBe(ScopeActivation.OnScopeCreated);
  });

  it('allows the same id to coexist in lists for different scopes', () => {
    interface IDual {
      tag: string;
    }
    const IDual = createDecorator<IDual>('scoped-dual');
    class AppDual implements IDual {
      tag = 'app';
    }
    class SessionDual implements IDual {
      tag = 'session';
    }
    const appEntries = collectScopedServices(LifecycleScope.App, (add) => add(IDual, AppDual));
    const sessionEntries = collectScopedServices(LifecycleScope.Session, (add) => add(IDual, SessionDual));

    expect(appEntries).toHaveLength(1);
    expect(sessionEntries).toHaveLength(1);
    expect(appEntries[0]?.id).toBe(IDual);
    expect(sessionEntries[0]?.id).toBe(IDual);
    expect(appEntries[0]?.descriptor.ctor).toBe(AppDual);
    expect(sessionEntries[0]?.descriptor.ctor).toBe(SessionDual);
  });

  it('rejects a duplicate registration within the same list', () => {
    expect(() =>
      collectScopedServices(LifecycleScope.App, (add) => {
        add(IApp, AppSvc, ScopeActivation.OnDemand, 'first');
        add(IApp, AppSvc, ScopeActivation.OnDemand, 'second');
      }),
    ).toThrow(/duplicate scoped service registration for 'scoped-app' in scope 'app'/);
  });

  it('rejects a duplicate registration through an aliased id reference', () => {
    const IAliasedApp = IApp;
    expect(() =>
      collectScopedServices(LifecycleScope.App, (add) => {
        add(IApp, AppSvc);
        add(IAliasedApp, AppSvc);
      }),
    ).toThrow(/duplicate scoped service registration/);
  });

  it('provides only the services listed for each scope', () => {
    const app = createAppScope({ services: (add) => add(IApp, AppSvc) });
    try {
      const session = app.createChild(LifecycleScope.Session, 's1', {
        services: (add) => add(ISession, SessionSvc),
      });
      const agent = session.createChild(LifecycleScope.Agent, 'main', {
        services: (add) => add(IAgent, AgentSvc),
      });
      expect(app.accessor.get(IApp).tag).toBe('app');
      expect(session.accessor.get(ISession).tag).toBe('session');
      expect(agent.accessor.get(IAgent).tag).toBe('agent');
      expect(() => app.accessor.get(ISession)).toThrow();
      expect(() => session.accessor.get(IAgent)).toThrow();
    } finally {
      app.dispose();
    }
  });

  it('lets seeds take precedence over listed services', () => {
    const seeded: IApp = { tag: 'override' };
    const app = createAppScope({
      seeds: [[IApp, seeded]],
      services: (add) => add(IApp, AppSvc),
    });
    try {
      expect(app.accessor.get(IApp)).toBe(seeded);
    } finally {
      app.dispose();
    }
  });

  it('passes SyncDescriptor static arguments ahead of decorated service dependencies', () => {
    interface IGreeting {
      readonly _serviceBrand: undefined;
      readonly prefix: string;
    }
    const IGreeting = createDecorator<IGreeting>('scoped-greeting');
    class GreetingSvc implements IGreeting {
      declare readonly _serviceBrand: undefined;
      constructor(readonly prefix: string) {}
    }
    interface IConfigured {
      readonly summary: string;
    }
    const IConfigured = createDecorator<IConfigured>('scoped-configured');
    class ConfiguredSvc implements IConfigured {
      readonly summary: string;
      constructor(label: string, count: number, @IGreeting greeting: IGreeting) {
        this.summary = `${label}:${count}:${greeting.prefix}`;
      }
    }
    const app = createAppScope({
      services: (add) => {
        add(IGreeting, new SyncDescriptor(GreetingSvc, ['injected']));
        add(IConfigured, new SyncDescriptor(ConfiguredSvc, ['custom', 2]));
      },
    });
    try {
      expect(app.accessor.get(IConfigured).summary).toBe('custom:2:injected');
    } finally {
      app.dispose();
    }
  });

  it('collectModules composes domain modules per scope in declaration order', () => {
    const modules: CompositionModule[] = [
      {
        name: 'alpha',
        app: (add) => add(IApp, AppSvc),
        agent: (add) => add(IAgent, AgentSvc),
      },
      {
        name: 'beta',
        session: (add) => add(ISession, SessionSvc),
      },
    ];
    const byScope = collectModules(modules);
    expect(collectScopedServices(LifecycleScope.App, byScope[LifecycleScope.App]).map((e) => e.id)).toEqual([IApp]);
    expect(collectScopedServices(LifecycleScope.Session, byScope[LifecycleScope.Session]).map((e) => e.id)).toEqual([ISession]);
    expect(collectScopedServices(LifecycleScope.Agent, byScope[LifecycleScope.Agent]).map((e) => e.id)).toEqual([IAgent]);
  });

  it('lets configureContainer replace a listed service before eager activation', () => {
    let defaultConstructions = 0;
    class CountingAppSvc implements IApp {
      tag = 'app' as const;
      constructor() {
        defaultConstructions += 1;
      }
    }
    const app = createAppScope({
      services: (add) => add(IApp, CountingAppSvc),
      configureContainer: (container) => {
        container.provide(IApp, new OverrideAppSvc());
      },
    });
    try {
      expect(app.accessor.get(IApp)).toBeInstanceOf(OverrideAppSvc);
      expect(defaultConstructions).toBe(0);
    } finally {
      app.dispose();
    }
  });
});
