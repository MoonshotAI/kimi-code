import { IEnvironmentService } from '#/app/environment/environment';
import { describe, expect, it } from 'vitest';

import { Emitter, Event } from '#/_base/event';
import { createScopedTestHost } from '#/_base/di/test';
import { LifecycleScope } from '#/app/scopes';
import type { ISessionEventBus } from '#/app/event/eventBus';
import { AgentEnvironmentService, IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import type { EnvironmentBinding } from '#/environment/environment';
import { EnvironmentRegistry } from '#/environment/environmentRegistry';
import { fakeEnvironment, stubAgentEnvironment } from '../../environment/stubs';
import { AgentWorkspaceContextService } from '#/session/workspaceContext/agentWorkspaceContextService';
import {
  ISessionContext,
  makeSessionContext,
} from '#/session/sessionContext/sessionContext';
import { ISessionStateService } from '#/session/state/sessionState';
import { SessionStateService } from '#/session/state/sessionStateService';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { ISessionWorkdir } from '#/session/workdir/workdir';
import {
  ISessionWorkspaceContext,
} from '#/session/workspaceContext/workspaceContext';
import {
  SessionWorkspaceContextService,
  workspaceContextAdditionalDirsKey,
  workspaceContextWorkDirKey,
} from '#/session/workspaceContext/workspaceContextService';
import type { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { stubAgentContext } from '../../agent/agentContext/stubs';

interface AgentHarness {
  readonly shadow: AgentWorkspaceContextService;
  readonly binding: IAgentEnvironmentBindingService & { apply(next: EnvironmentBinding): void };
}

function setup(options: {
  readonly sessionCwd?: string;
  readonly primaryByWorkspace?: Readonly<Record<string, string>>;
} = {}) {
  const registry = new EnvironmentRegistry();
  registry.register(fakeEnvironment('local', 'local-one'));
  registry.register(fakeEnvironment('remote', 'remote-one'));
  const sessionState = new SessionStateService();
  sessionState.contributeState(workspaceContextWorkDirKey);
  sessionState.contributeState(workspaceContextAdditionalDirsKey);
  const sessionCwd = options.sessionCwd ?? '/workspace';
  sessionState.set(workspaceContextWorkDirKey, sessionCwd);
  sessionState.set(workspaceContextAdditionalDirsKey, ['/extra']);
  const session = makeSessionContext({
    sessionId: 'session',
    workspaceId: 'workspace',
    sessionDir: '/session',
    sessionScope: 'sessions/session',
    cwd: sessionCwd,
  });
  const workspaceInfo = {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    primaryByWorkspace: options.primaryByWorkspace ?? {},
    additionalDirs: ['/extra'],
    onDidChange: () => ({ dispose: () => {} }),
  };
  const workspaces = {
    _serviceBrand: undefined,
    onDidChange: () => ({ dispose: () => {} }),
    get: () => ({ environments: registry }),
  } as unknown as IProjectInstanceManager;
  const busHandlers = new Map<string, ((event: { readonly agentId?: string }) => void)[]>();
  const eventBus = {
    subscribe: (cls: { readonly type: string }, handler: (event: { readonly agentId?: string }) => void) => {
      const handlers = busHandlers.get(cls.type) ?? [];
      handlers.push(handler);
      busHandlers.set(cls.type, handlers);
      return { dispose: () => {} };
    },
  } as unknown as ISessionEventBus;

  function agent(agentId: string, initial: EnvironmentBinding): AgentHarness {
    const bindingEmitter = new Emitter<EnvironmentBinding>();
    let current = initial;
    const binding = {
      _serviceBrand: undefined,
      onDidChange: bindingEmitter.event,
      get current() {
        return current;
      },
      get: () => current,
      apply(next: EnvironmentBinding) {
        current = next;
        bindingEmitter.fire(next);
      },
    } as unknown as IAgentEnvironmentBindingService & { apply(next: EnvironmentBinding): void };
    const scopeContext = {
      _serviceBrand: undefined,
      agentId,
      agentContext: stubAgentContext(agentId, 1),
      scope: (subKey?: string) => subKey ?? '',
    };
    const environment = new AgentEnvironmentService(scopeContext, binding, registry as unknown as IEnvironmentService, eventBus, session, workspaceInfo, {
      _serviceBrand: undefined,
      decorate: (lease) => lease,
    });
    const shadow = new AgentWorkspaceContextService(sessionState, {
      current: environment,
      onDidChange: () => ({ dispose: () => {} }),
    });
    return { shadow, binding };
  }

  return {
    agent,
    registry,
    sessionState,
  };
}

describe('AgentWorkspaceContextService', () => {
  it('derives the workDir from each agent binding', () => {
    const { agent } = setup();
    const main = agent('main', { environmentId: 'local' });
    const sub = agent('agent-1', { environmentId: 'local' });

    expect(main.shadow.workDir).toBe('/workspace');

    main.binding.apply({ environmentId: 'remote', cwd: '/remote/work' });
    expect(main.shadow.workDir).toBe('/remote/work');
    expect(main.shadow.additionalDirs).toEqual(['/extra']);

    expect(sub.shadow.workDir).toBe('/workspace');
    expect(sub.shadow.additionalDirs).toEqual(['/extra']);
  });

  it('resolves and guards paths against the derived roots', () => {
    const { agent } = setup();
    const main = agent('main', { environmentId: 'remote', cwd: '/remote/work' });

    expect(main.shadow.resolve('src/index.ts')).toBe('/remote/work/src/index.ts');
    expect(main.shadow.isWithin('/remote/work/src')).toBe(true);
    expect(main.shadow.isWithin('/elsewhere')).toBe(false);
    expect(() => main.shadow.assertAllowed('/elsewhere', 'read')).toThrowError(/outside workspace/);
  });
});

describe('ISessionWorkspaceContext scope resolution', () => {
  const sessionContext = makeSessionContext({
    sessionId: 's',
    workspaceId: 'workspace',
    sessionDir: '/session',
    sessionScope: 'sessions/s',
    cwd: '/host/session/cwd',
  });
  const workspaceInfo = {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    primaryByWorkspace: {},
    additionalDirs: [],
    onDidChange: Event.None,
  } as unknown as ISessionProjectInfo;

  it('resolves the session service at session scope and the binding-derived shadow at agent scope', () => {
    const host = createScopedTestHost([], {
      session: (add) => {
        add(ISessionStateService, SessionStateService);
        add(ISessionWorkspaceContext, SessionWorkspaceContextService);
      },
      agent: (add) => add(ISessionWorkspaceContext, AgentWorkspaceContextService),
    });
    try {
      const session = host.child(LifecycleScope.Session, 'session-1', [
        [ISessionContext, sessionContext],
        [ISessionProjectInfo, workspaceInfo],
        [ISessionWorkdir, { _serviceBrand: undefined, environmentId: 'local' } as ISessionWorkdir],
      ]);
      const fromSession = session.accessor.get(ISessionWorkspaceContext);
      expect(fromSession).toBeInstanceOf(SessionWorkspaceContextService);
      expect(fromSession.workDir).toBe('/host/session/cwd');

      const environment = stubAgentEnvironment(fakeEnvironment('docker-dev', 'remote-one'), {
        workDir: '/home',
      });
      const agent = host.childOf(session, LifecycleScope.Agent, 'agent-1', [
        [IAgentEnvironmentService, environment],
      ]);
      const fromAgent = agent.accessor.get(ISessionWorkspaceContext);
      expect(fromAgent).toBeInstanceOf(AgentWorkspaceContextService);
      expect(fromAgent.workDir).toBe('/home');
      expect(fromAgent.additionalDirs).toEqual([]);
    } finally {
      host.dispose();
    }
  });
});
