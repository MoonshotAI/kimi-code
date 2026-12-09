import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { IInstantiationService } from '#/_base/di/instantiation';
import { DisposableStore } from '#/_base/di/lifecycle';
import { SILENT_TEST_LOGGER, TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IFlagService } from '#/app/flag/flag';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { ISuperAgentService } from '#/features/superAgent/execution/superAgentService';
import { IAgentSuperAgentModeService } from '#/features/superAgent/mode/superAgentMode';
import { markSuperAgentFeatureAssembled, withdrawSuperAgentFeatureAssembled } from '#/features/superAgent/mode/superAgentModeAssembled';
import { AgentSuperAgentModeService } from '#/features/superAgent/mode/superAgentModeService';
import {
  SUPERAGENT_MODE_ALLOWED_TOOLS,
  SUPERAGENT_MODE_TOOL_CONTRIBUTIONS,
  SUPERAGENT_MODE_TOOL_NAMES,
} from '#/features/superAgent/mode/superAgentModeTools';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionToolPolicy } from '#/session/sessionToolPolicy/sessionToolPolicy';
import { IEventDispatcher } from '#/state/eventDispatcher';

type RestoreHook = (ctx: unknown, next: () => Promise<void>) => Promise<void>;

describe('AgentSuperAgentModeService', () => {
  const toolNamesById = new Map<unknown, string>(
    SUPERAGENT_MODE_TOOL_CONTRIBUTIONS.map((tool) => [tool.id, tool.name]),
  );
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let flagOn: boolean;
  let flags: IFlagService;
  let assembled: boolean;
  let startError: Error | undefined;
  let inactiveTools: string[];
  let unresolvableTools: string[];
  let policyError: Error | undefined;
  let sessionPolicyError: Error | undefined;
  let agentId: string;
  let stateValues: Map<unknown, unknown>;
  let dispatched: { readonly type: string }[];
  let registered: string[];
  let registrationDisclosures: (string | undefined)[];
  let profileTools: string[];
  let registryRevision: number;
  let guards: ((tool: { readonly name: string; readonly source: 'builtin' }) => string | undefined)[];
  let beforeExecuteHooks: Array<(event: Record<string, unknown>) => void>;
  let reminderNotifications: Array<{ readonly content: string; readonly variant: string }>;
  let allowed: readonly string[];
  let sessionAllowed: readonly string[];
  let restoreHooks: RestoreHook[];

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    flagOn = true;
    assembled = true;
    startError = undefined;
    inactiveTools = [];
    unresolvableTools = [];
    policyError = undefined;
    sessionPolicyError = undefined;
    agentId = 'main';
    stateValues = new Map();
    dispatched = [];
    registered = [];
    registrationDisclosures = [];
    profileTools = [];
    registryRevision = 0;
    guards = [];
    beforeExecuteHooks = [];
    reminderNotifications = [];
    allowed = [];
    sessionAllowed = [];
    restoreHooks = [];

    ix.stub(IEventDispatcher, {
      dispatch: (event: { readonly type: string }) => {
        dispatched.push(event);
        if (event.type === 'superagent_mode.enter') stateValues.set('superagentMode', true);
        if (event.type === 'superagent_mode.exit') stateValues.set('superagentMode', false);
        return Promise.resolve();
      },
      hooks: {
        onDidRestore: {
          register: (_id: string, hook: RestoreHook) => {
            restoreHooks.push(hook);
            return {
              dispose: () => {
                restoreHooks = restoreHooks.filter((entry) => entry !== hook);
              },
            };
          },
        },
      },
    } as unknown as IEventDispatcher);
    ix.stub(IAgentStateService, {
      contributeState: (key: { readonly name?: string }) => {
        stateValues.set(key.name ?? key, false);
        return { dispose: () => {} };
      },
      get: (key: { readonly name?: string }) => stateValues.get(key.name ?? key) ?? false,
    } as unknown as IAgentStateService);
    ix.stub(IAgentToolPolicyService, {
      isToolActiveForProfile: (_profile: unknown, name: string) => !inactiveTools.includes(name),
      setSessionAllowedTools: (names: readonly string[]) => {
        if (policyError !== undefined) return Promise.reject(policyError);
        allowed = [...names];
        sessionAllowed = [...names];
        return Promise.resolve();
      },
    } as unknown as IAgentToolPolicyService);
    ix.stub(ISessionToolPolicy, {
      allowedTools: () => sessionAllowed,
      setAllowedTools: (names: readonly string[]) => {
        if (sessionPolicyError !== undefined) return Promise.reject(sessionPolicyError);
        sessionAllowed = [...names];
        return Promise.resolve();
      },
    } as unknown as ISessionToolPolicy);
    ix.stub(ILogService, SILENT_TEST_LOGGER);
    ix.stub(IAgentToolExecutorService, {
      registerToolCallGuard: (
        guard: (tool: { readonly name: string; readonly source: 'builtin' }) => string | undefined,
      ) => {
        guards.push(guard);
        return {
          dispose: () => {
            guards = guards.filter((entry) => entry !== guard);
          },
        };
      },
      onBeforeExecuteTool: (hook: (event: Record<string, unknown>) => void) => {
        beforeExecuteHooks.push(hook);
        return {
          dispose: () => {
            beforeExecuteHooks = beforeExecuteHooks.filter((entry) => entry !== hook);
          },
        };
      },
    } as unknown as IAgentToolExecutorService);
    ix.stub(IAgentProfileService, {
      data: () => ({ activeToolNames: undefined, disallowedTools: undefined }),
      addActiveTool: (name: string) => {
        profileTools.push(name);
      },
      removeActiveTool: (name: string) => {
        profileTools = profileTools.filter((entry) => entry !== name);
      },
    } as unknown as IAgentProfileService);
    ix.stub(IAgentScopeContext, {
      get agentId() {
        return agentId;
      },
    } as unknown as IAgentScopeContext);
    ix.stub(ISessionContext, { sessionId: 'session-1' } as unknown as ISessionContext);
    flags = {
      enabled: (id: string) => flagOn && id === 'superagent',
    } as unknown as IFlagService;
    ix.stub(IFlagService, flags);
    markSuperAgentFeatureAssembled(flags);
    ix.stub(ISuperAgentService, {
      ensureStarted: () => (startError === undefined ? Promise.resolve() : Promise.reject(startError)),
    } as unknown as ISuperAgentService);
    ix.stub(IAgentToolRegistryService, {
      get revision() {
        return registryRevision;
      },
      register: (tool: { readonly name: string }, options?: { readonly disclosure?: string }) => {
        registered.push(tool.name);
        registrationDisclosures.push(options?.disclosure);
        registryRevision += 1;
        return {
          dispose: () => {
            registered = registered.filter((name) => name !== tool.name);
            registryRevision += 1;
          },
        };
      },
    } as unknown as IAgentToolRegistryService);
    ix.stub(IAgentReminderService, {
      register: () => ({ dispose: () => {} }),
      notify: (content: string, notification: { readonly variant: string }) => {
        reminderNotifications.push({ content, variant: notification.variant });
      },
    } as unknown as IAgentReminderService);
    ix.stub(IAgentContextMemoryService, {
      get: () => [],
    } as unknown as IAgentContextMemoryService);
    ix.stub(
      IInstantiationService,
      {
        invokeFunction: (
          fn: (accessor: { get: (token: unknown) => unknown }) => unknown,
        ): unknown =>
          fn({
            get: (token: unknown) => {
              if (token === ISuperAgentService) return ix.get(ISuperAgentService);
              const name = toolNamesById.get(token);
              if (name === undefined) return { name: 'unknown-tool' };
              if (!flagOn || !assembled || unresolvableTools.includes(name)) {
                throw new Error(`unknown service '${name}'`);
              }
              return { name };
            },
          }),
      } as unknown as IInstantiationService,
    );
    ix.set(IAgentSuperAgentModeService, new SyncDescriptor(AgentSuperAgentModeService));
  });

  afterEach(() => {
    withdrawSuperAgentFeatureAssembled(flags);
    disposables.dispose();
  });

  async function runRestoreHooks(): Promise<void> {
    const hook = restoreHooks[0];
    if (hook === undefined) throw new Error('no restore hook registered');
    await hook({}, () => Promise.resolve());
  }

  it('refuses every entry that cannot be honored', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);

    agentId = 'sub-1';
    expect(await mode.enter()).toEqual({ entered: false, reason: 'not-main-agent' });
    agentId = 'main';

    flagOn = false;
    expect(await mode.enter()).toEqual({ entered: false, reason: 'experiment-off' });
    flagOn = true;

    withdrawSuperAgentFeatureAssembled(flags);
    expect(await mode.enter()).toEqual({ entered: false, reason: 'feature-not-assembled' });
    markSuperAgentFeatureAssembled(flags);

    inactiveTools = [...SUPERAGENT_MODE_TOOL_NAMES];
    expect(await mode.enter()).toEqual({ entered: false, reason: 'tools-disabled' });
    inactiveTools = [];

    startError = new Error('no workspace');
    expect(await mode.enter()).toEqual({ entered: false, reason: 'runtime-unavailable' });

    expect(mode.isActive).toBe(false);
    expect(registered).toEqual([]);
    expect(guards).toEqual([]);
    expect(dispatched).toEqual([]);
  });

  it('registers the coordination tools, restricts the session and guards execution', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);

    expect(await mode.enter()).toEqual({ entered: true });
    expect(mode.isActive).toBe(true);
    expect(registered).toEqual([...SUPERAGENT_MODE_TOOL_NAMES]);
    expect(registrationDisclosures).toEqual(SUPERAGENT_MODE_TOOL_NAMES.map(() => 'inline'));
    expect(profileTools).toEqual([...SUPERAGENT_MODE_TOOL_NAMES]);
    expect(allowed).toEqual([...SUPERAGENT_MODE_ALLOWED_TOOLS]);
    expect(dispatched.map((event) => event.type)).toEqual(['superagent_mode.enter']);

    const guard = guards[0];
    expect(guard).toBeDefined();
    expect(guard?.({ name: 'Bash', source: 'builtin' })).toContain('SuperAgent mode');
    expect(guard?.({ name: 'Write', source: 'builtin' })).toContain('SuperAgent mode');
    expect(guard?.({ name: 'AskUserQuestion', source: 'builtin' })).toBeUndefined();
    expect(guard?.({ name: SUPERAGENT_MODE_TOOL_NAMES[0] ?? '', source: 'builtin' })).toBeUndefined();
  });

  it('denies a tool that appears after the mode was entered', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);

    expect(await mode.enter()).toEqual({ entered: true });
    const guard = guards[0];

    expect(guard?.({ name: 'mcp__example__search', source: 'builtin' })).toContain('SuperAgent mode');
    expect(guard?.({ name: 'Agent', source: 'builtin' })).toContain('SuperAgent mode');
    expect(allowed).toEqual([...SUPERAGENT_MODE_ALLOWED_TOOLS]);
  });

  it('is idempotent on repeated entry and fully restores on exit', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);

    expect(await mode.enter()).toEqual({ entered: true });
    const revisionAfterEnter = registryRevision;
    const guardsAfterEnter = guards.length;

    expect(await mode.enter()).toEqual({ entered: true });
    expect(registryRevision).toBe(revisionAfterEnter);
    expect(guards).toHaveLength(guardsAfterEnter);
    expect(dispatched.map((event) => event.type)).toEqual(['superagent_mode.enter']);

    await mode.exit();

    expect(mode.isActive).toBe(false);
    expect(registered).toEqual([]);
    expect(profileTools).toEqual([]);
    expect(guards).toEqual([]);
    expect(allowed).toEqual([]);
    expect(dispatched.map((event) => event.type)).toEqual([
      'superagent_mode.enter',
      'superagent_mode.exit',
    ]);

    await mode.exit();
    expect(dispatched.map((event) => event.type)).toHaveLength(2);
  });

  it('leaves a restored mode and clears the persisted allowlist when the flag is off', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);
    stateValues.set('superagentMode', true);
    allowed = [...SUPERAGENT_MODE_ALLOWED_TOOLS];
    sessionAllowed = [...SUPERAGENT_MODE_ALLOWED_TOOLS];
    flagOn = false;

    await runRestoreHooks();

    expect(mode.isActive).toBe(false);
    expect(registered).toEqual([]);
    expect(guards).toEqual([]);
    expect(sessionAllowed).toEqual([]);
    expect(dispatched.map((event) => event.type)).toEqual(['superagent_mode.exit']);
  });

  it('leaves a restored mode when the feature is not assembled', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);
    stateValues.set('superagentMode', true);
    sessionAllowed = [...SUPERAGENT_MODE_ALLOWED_TOOLS];
    assembled = false;
    withdrawSuperAgentFeatureAssembled(flags);

    await runRestoreHooks();

    expect(mode.isActive).toBe(false);
    expect(registered).toEqual([]);
    expect(sessionAllowed).toEqual([]);
  });

  it('restores the coordination tools when the mode is still available', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);
    stateValues.set('superagentMode', true);

    await runRestoreHooks();

    expect(mode.isActive).toBe(true);
    expect(registered).toEqual([...SUPERAGENT_MODE_TOOL_NAMES]);
    expect(allowed).toEqual([...SUPERAGENT_MODE_ALLOWED_TOOLS]);
    expect(dispatched).toEqual([]);
  });

  it('keeps restoring when one coordination tool cannot be resolved', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);
    stateValues.set('superagentMode', true);
    unresolvableTools = [SUPERAGENT_MODE_TOOL_NAMES[0] ?? ''];

    await runRestoreHooks();

    expect(mode.isActive).toBe(true);
    expect(registered).toEqual(SUPERAGENT_MODE_TOOL_NAMES.slice(1));
  });

  it('clears the allowlist on the session policy when the agent policy rejects', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);
    expect(await mode.enter()).toEqual({ entered: true });
    policyError = new Error('agent profile is not bound');

    await mode.exit();

    expect(sessionAllowed).toEqual([]);
    expect(registered).toEqual([]);
    expect(guards).toEqual([]);
    expect(dispatched.map((event) => event.type)).toEqual([
      'superagent_mode.enter',
      'superagent_mode.exit',
    ]);
  });

  it('keeps the coordination tools registered when the allowlist cannot be cleared', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);
    expect(await mode.enter()).toEqual({ entered: true });
    policyError = new Error('agent profile is not bound');
    sessionPolicyError = new Error('state write failed');

    await expect(mode.exit()).rejects.toThrow('state write failed');

    expect(registered).toEqual([...SUPERAGENT_MODE_TOOL_NAMES]);
    expect(guards).toHaveLength(1);
    expect(sessionAllowed).toEqual([...SUPERAGENT_MODE_ALLOWED_TOOLS]);
    expect(dispatched.map((event) => event.type)).toEqual(['superagent_mode.enter']);
  });

  it('enforces coordinator round budget across read/poll turns and clears hook on exit', async () => {
    const mode = ix.get(IAgentSuperAgentModeService);
    expect(await mode.enter()).toEqual({ entered: true });
    expect(beforeExecuteHooks).toHaveLength(1);

    const vetoes: Array<{ readonly output: string; readonly isError?: boolean }> = [];
    const dispatchRead = (batch: readonly unknown[]) => {
      beforeExecuteHooks[0]?.({
        turnId: 1,
        toolCall: { type: 'function', id: 'tc', name: 'SuperAgentRead', arguments: '{}' },
        toolCalls: batch,
        args: {},
        veto: (result: { readonly output: string; readonly isError?: boolean }) => vetoes.push(result),
      });
    };

    dispatchRead([]);
    dispatchRead([]);
    expect(reminderNotifications).toEqual([]);
    dispatchRead([]);
    expect(reminderNotifications).toHaveLength(1);
    expect(reminderNotifications[0]?.variant).toBe('superagent_round_budget');

    dispatchRead([]);
    dispatchRead([]);
    dispatchRead([]);
    expect(vetoes).toEqual([]);

    dispatchRead([]);
    expect(vetoes).toHaveLength(1);
    expect(vetoes[0]?.isError).toBe(true);
    expect(vetoes[0]?.output).toContain('Coordinator read/poll budget (6 rounds) exceeded');

    await mode.exit();
    expect(beforeExecuteHooks).toEqual([]);
  });
});
