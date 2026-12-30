import { describe, expect, it } from 'vitest';

import {
  BUILTIN_AGENT_PROFILES,
  DEFAULT_AGENT_PROFILE,
  DEFAULT_SUBAGENT_PROFILE,
} from '#/session/agentLifecycle/profile/profiles';

describe('builtin agent profiles', () => {
  it('registers only the default main agent profile in the builtin catalog', () => {
    expect(BUILTIN_AGENT_PROFILES.map((profile) => profile.name)).toEqual(['agent']);
    expect(DEFAULT_AGENT_PROFILE.subagents).toBeUndefined();
  });

  it('allows TowerExec and its sandbox ops to execute under the default profile', () => {
    expect(DEFAULT_AGENT_PROFILE.tools).toContain('TowerExec');
    for (const name of ['TowerInit', 'TowerPlan', 'TowerSpawn', 'TowerMerge', 'TowerRebase', 'TowerTeardown']) {
      expect(DEFAULT_AGENT_PROFILE.tools).toContain(name);
    }
    expect(DEFAULT_AGENT_PROFILE.tools).not.toContain('TowerComplete');
  });

  it('keeps main-agent orchestration tools out of the default subagent profile', () => {
    for (const profile of [...BUILTIN_AGENT_PROFILES, DEFAULT_SUBAGENT_PROFILE]) {
      expect(profile.tools ?? []).not.toContain('EnterPlanMode');
    }
    expect(DEFAULT_AGENT_PROFILE.tools).toContain('ExitPlanMode');
    for (const tool of ['Agent', 'AgentSwarm', 'AskUserQuestion', 'ExitPlanMode', 'CreateGoal', 'TowerExec']) {
      expect(DEFAULT_SUBAGENT_PROFILE.tools).not.toContain(tool);
    }
  });

  it('renders a standalone default subagent prompt without main-agent or dynamic runtime sections', () => {
    const context = { cwd: '/work', agentsMd: 'SENTINEL_AGENTS_BODY' };
    const subagentPrompt = DEFAULT_SUBAGENT_PROFILE.renderSystemPrompt(context).text;

    expect(DEFAULT_SUBAGENT_PROFILE.name).toBe('subagent');
    expect(subagentPrompt).toMatch(/^You are a subagent of Kimi Code;/);
    expect(subagentPrompt).toContain('git status');
    expect(subagentPrompt).not.toContain('# Coding');
    expect(subagentPrompt).not.toContain('# Communicating with the user');
    expect(subagentPrompt).not.toContain('# Project information');
    expect(subagentPrompt).not.toContain('SENTINEL_AGENTS_BODY');
  });
});
