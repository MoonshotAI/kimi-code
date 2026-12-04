import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';

import { USER_PROMPT_ORIGIN } from '#/agent/contextMemory/types';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { TurnEnded } from '#/agent/loop/turnOps';
import { IAgentProfileService } from '#/agent/profile/profile';
import { TOOLS_SECTION } from '#/agent/toolPolicy/configSection';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { ConfigTarget, IConfigService } from '#/app/config/config';
import { IEventBus } from '#/app/event/eventBus';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionToolPolicy } from '#/session/sessionToolPolicy/sessionToolPolicy';

import { createTestAgent, type TestAgentContext } from '../../harness';

const MOCK_MODEL = 'mock-model';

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
    const get = spyOn(config, 'get');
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

  it('restricts the session to an allowlist and restores it when cleared', async () => {
    const policy = ctx.get(IAgentToolPolicyService);
    const sessionPolicy = ctx.get(ISessionToolPolicy);
    const before = policy.getPolicyFingerprint();

    await sessionPolicy.setAllowedTools(['AskUserQuestion', 'mcp__example__*']);

    expect(policy.isToolActive('AskUserQuestion')).toBe(true);
    expect(policy.isToolActive('Bash')).toBe(false);
    expect(policy.isToolActiveForDisclosure('Bash')).toBe(false);
    expect(policy.isToolActiveForProfile({}, 'Bash')).toBe(false);
    expect(policy.isToolActive('mcp__example__search', 'mcp')).toBe(true);
    expect(policy.isToolDenied('Bash')).toBe(true);
    expect(policy.getPolicyFingerprint()).not.toBe(before);

    await sessionPolicy.setAllowedTools([]);

    expect(policy.isToolActive('Bash')).toBe(true);
    expect(policy.isToolActiveForDisclosure('Bash')).toBe(true);
    expect(policy.isToolDenied('Bash')).toBe(false);
    expect(policy.getPolicyFingerprint()).toBe(before);
  });

  it('refuses to set a session allowlist while no profile is bound', async () => {
    const policy = ctx.get(IAgentToolPolicyService);
    await expect(policy.setSessionAllowedTools(['Bash'])).rejects.toThrow();
  });

  it('takes the turn snapshot on first use so a tool activated during TurnStarted is active', async () => {
    const policy = ctx.get(IAgentToolPolicyService);
    const profile = ctx.get(IAgentProfileService);
    const bus = ctx.get(IEventBus);
    await profile.bind({ profile: DEFAULT_AGENT_PROFILE_NAME, model: MOCK_MODEL });

    bus.publish(new TurnStarted({ agentId: MAIN_AGENT_ID, turnId: 1, origin: USER_PROMPT_ORIGIN }));
    profile.addActiveTool('LateTurnTool');
    expect(policy.isToolActive('LateTurnTool')).toBe(true);

    profile.addActiveTool('AfterSnapshotTool');
    expect(policy.isToolActive('AfterSnapshotTool')).toBe(false);

    bus.publish(
      new TurnEnded({ agentId: MAIN_AGENT_ID, turnId: 1, reason: 'completed' }),
    );
    bus.publish(new TurnStarted({ agentId: MAIN_AGENT_ID, turnId: 2, origin: USER_PROMPT_ORIGIN }));
    expect(policy.isToolActive('AfterSnapshotTool')).toBe(true);
  });
});
