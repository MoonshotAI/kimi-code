import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createDecorator } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { createServices } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { ProfileData } from '#/features/agentProfile/agent/profile';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { TOOLS_SECTION } from '#/features/permission/agent/toolPolicy/configSection';
import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { AgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicyService';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import {
  AgentToolContribution,
  type AgentToolContributionOptions,
} from '#/agent/toolRegistry/toolContribution';
import { IConfigService, ConfigTarget } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { IManagedPolicyService } from '#/features/managedPolicy/managedPolicy';
import type { Environment, EnvironmentCapability } from '#/environment/environment';
import { ISessionToolPolicy } from '#/features/permission/session/sessionToolPolicy/sessionToolPolicy';
import { ISessionToolPolicyGate } from '#/features/permission/session/sessionToolPolicyGate/sessionToolPolicyGate';
import type { NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';

import { createTestAgent, type TestAgentContext } from '../../../../harness';
import { stubToolExecutorEvents } from '../../../../agent/toolExecutor/stubs';

describe('AgentToolPolicyService', () => {
  let ctx: TestAgentContext;

  beforeEach(async () => {
    ctx = createTestAgent();
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it('uses the known source for deny globs and infers it only when omitted', async () => {
    const policy = ctx.get(IAgentToolPolicyService);
    const config = ctx.get(IConfigService);
    const name = 'mcp__example__search';
    await config.replace(TOOLS_SECTION, { disabled: ['mcp__example__*'] }, ConfigTarget.Memory);
    expect(policy.isToolDenied(name)).toBe(true);
    expect(policy.isToolDenied(name, 'mcp')).toBe(true);
    expect(policy.isToolDenied(name, 'user')).toBe(false);
    expect(policy.isToolDenied(name, 'builtin')).toBe(false);

    await config.replace(TOOLS_SECTION, { disabled: [name] }, ConfigTarget.Memory);
    expect(policy.isToolDenied(name, 'user')).toBe(true);
  });

  it('follows changes to the global tools policy without re-reading the tools section per check', async () => {
    const policy = ctx.get(IAgentToolPolicyService);
    const config = ctx.get(IConfigService);
    const get = vi.spyOn(config, 'get');
    const toolsSectionReads = (): number =>
      get.mock.calls.filter(([domain]) => domain === TOOLS_SECTION).length;

    expect(policy.isToolActive('Bash')).toBe(true);
    expect(policy.isToolActiveForProfile({}, 'Bash')).toBe(true);
    expect(policy.isToolDenied('Bash')).toBe(false);
    expect(toolsSectionReads()).toBe(0);

    await config.replace(TOOLS_SECTION, { disabled: ['Bash'] }, ConfigTarget.Memory);
    get.mockClear();
    expect(policy.isToolActive('Bash')).toBe(false);
    expect(policy.isToolActiveForProfile({}, 'Bash')).toBe(false);
    expect(policy.isToolActive('Read')).toBe(true);
    expect(policy.isToolDenied('Bash')).toBe(true);
    expect(policy.isToolDenied('Read')).toBe(false);
    expect(toolsSectionReads()).toBe(0);

    await config.replace(TOOLS_SECTION, { enabled: ['Read'] }, ConfigTarget.Memory);
    get.mockClear();
    expect(policy.isToolActive('Read')).toBe(true);
    expect(policy.isToolActive('Bash')).toBe(false);
    expect(policy.isToolDenied('Bash')).toBe(false);
    expect(toolsSectionReads()).toBe(0);

    await config.replace(TOOLS_SECTION, null, ConfigTarget.Memory);
    get.mockClear();
    expect(policy.isToolActive('Bash')).toBe(true);
    expect(policy.isToolDenied('Bash')).toBe(false);
    expect(toolsSectionReads()).toBe(0);
  });
});

describe('AgentToolPolicyService.isToolSupported', () => {
  const IAlphaTool = createDecorator<NativeAgentTool>('policyTestAlphaTool');
  const IBetaTool = createDecorator<NativeAgentTool>('policyTestBetaTool');
  const IGammaTool = createDecorator<NativeAgentTool>('policyTestGammaTool');

  let disposables: DisposableStore;
  let flagEnabled: boolean;
  let connectable: boolean;
  let capabilities: Set<EnvironmentCapability>;
  const profileData: {
    activeToolNames?: readonly string[];
    disallowedTools?: readonly string[];
  } = {};

  class ContributionHost extends Service {
    constructor() {
      super();
      const records: { id: typeof IAlphaTool; options: AgentToolContributionOptions }[] = [
        {
          id: IAlphaTool,
          options: {
            name: 'Alpha',
            when: (accessor) => accessor.get(IFlagService).enabled('wait_for'),
          },
        },
        {
          id: IBetaTool,
          options: { name: 'Beta', requiredEnvironmentCapabilities: ['fs'] },
        },
        {
          id: IGammaTool,
          options: { name: 'Gamma' },
        },
      ];
      for (const record of records) {
        this.provide(AgentToolContribution, { ...record, ctor: Object as never });
      }
    }
  }

  beforeEach(() => {
    disposables = new DisposableStore();
    flagEnabled = false;
    connectable = false;
    capabilities = new Set<EnvironmentCapability>(['fs', 'process']);
    delete profileData.activeToolNames;
    delete profileData.disallowedTools;
  });

  afterEach(() => {
    disposables.dispose();
  });

  function makePolicy(): IAgentToolPolicyService {
    const ix = createServices(disposables, {
      strict: true,
      additionalServices: (reg) => {
        reg.defineInstance(IFlagService, {
          _serviceBrand: undefined,
          enabled: (id: string) => id === 'wait_for' && flagEnabled,
        } as unknown as IFlagService);
        reg.definePartialInstance(IAgentLoopService, { data: () => profileData as ProfileData });
        reg.definePartialInstance(IConfigService, {
          get: <T = unknown>() => undefined as T,
          onDidSectionChange: Event.None as IConfigService['onDidSectionChange'],
        });
        reg.definePartialInstance(ISessionToolPolicy, { disabledTools: () => [] });
        reg.defineInstance(ISessionToolPolicyGate, {
          _serviceBrand: undefined,
          disabledTools: [],
          onDidChange: Event.None as Event<void>,
        });
        reg.definePartialInstance(IManagedPolicyService, { policy: {} as IManagedPolicyService['policy'] });
        reg.definePartialInstance(IAgentEnvironmentService, {
          isAvailable: (required: readonly EnvironmentCapability[] = []) =>
            required.every((capability) => capabilities.has(capability)),
          inspect: () => {
            if (!connectable) throw new Error('environment unavailable');
            return { connect: async () => {} } as unknown as Environment;
          },
        });
        reg.define(IAgentToolRegistryService, AgentToolRegistryService);
        reg.defineInstance(IAgentToolExecutorService, stubToolExecutorEvents().executor);
        reg.defineInstance(IAgentStateService, (() => {
          const states = new AgentStateService();
          states.contributeState(toolSelectKey);
          return states;
        })());
        reg.define(IAgentToolPolicyService, AgentToolPolicyService);
      },
    });
    disposables.add(ix.createInstance(ContributionHost));
    return ix.get(IAgentToolPolicyService);
  }

  it('evaluates when predicates lazily against current flags', () => {
    profileData.activeToolNames = ['Alpha', 'Gamma'];
    const policy = makePolicy();

    expect(policy.isToolSupported('Alpha')).toBe(false);
    expect(policy.isToolActive('Alpha')).toBe(false);
    expect(policy.isToolActiveForDisclosure('Alpha')).toBe(false);
    expect(policy.isToolActiveForProfile({ tools: ['Alpha'] }, 'Alpha')).toBe(false);

    flagEnabled = true;
    expect(policy.isToolSupported('Alpha')).toBe(true);
    expect(policy.isToolActive('Alpha')).toBe(true);
    expect(policy.isToolActiveForDisclosure('Alpha')).toBe(true);
    expect(policy.isToolActiveForProfile({ tools: ['Alpha'] }, 'Alpha')).toBe(true);
  });

  it('honors requiredEnvironmentCapabilities while keeping reconnectable environments supported', () => {
    const policy = makePolicy();
    expect(policy.isToolSupported('Beta')).toBe(true);
    expect(policy.isToolSupported('Gamma')).toBe(true);

    capabilities.delete('fs');
    expect(policy.isToolSupported('Beta')).toBe(false);
    expect(policy.isToolActive('Beta')).toBe(false);
    expect(policy.isToolSupported('Gamma')).toBe(true);

    connectable = true;
    expect(policy.isToolSupported('Beta')).toBe(true);
    expect(policy.isToolActive('Beta')).toBe(true);
  });

  it('treats tools without a contribution record as supported', () => {
    const policy = makePolicy();
    expect(policy.isToolSupported('mcp__server__search')).toBe(true);
    expect(policy.isToolSupported('Unregistered')).toBe(true);
  });

  it('applies built-in contribution availability only to built-in sources', () => {
    const policy = makePolicy();
    capabilities.delete('fs');

    expect(policy.isToolSupported('Alpha')).toBe(false);
    expect(policy.isToolSupported('Alpha', 'user')).toBe(true);
    expect(policy.isToolActive('Alpha', 'user')).toBe(true);
    expect(policy.isToolActiveForDisclosure('Alpha', 'user')).toBe(true);
    expect(policy.isToolActiveForProfile({ tools: ['Alpha'] }, 'Alpha', 'user')).toBe(true);
    expect(policy.isToolSupported('Beta')).toBe(false);
    expect(policy.isToolSupported('Beta', 'user')).toBe(true);
  });
});
