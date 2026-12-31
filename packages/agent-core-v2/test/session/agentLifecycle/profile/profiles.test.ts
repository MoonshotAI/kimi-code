import { describe, expect, it } from 'vitest';

import { getAgentProfileContributions } from '#/features/agentProfile/catalog/contribution';
import '#/features/plan/profile/plan';
import '#/session/agentLifecycle/profile/profiles';

function profile(name: string) {
  const found = getAgentProfileContributions().find((p) => p.name === name);
  expect(found, `builtin profile "${name}" is registered`).toBeDefined();
  return found!;
}

describe('builtin agent profiles', () => {
  it('allows TowerExec and its sandbox ops to execute under the default profile', () => {
    const agent = profile('agent');
    expect(agent.tools).toContain('TowerExec');
    for (const name of ['TowerInit', 'TowerPlan', 'TowerSpawn', 'TowerMerge', 'TowerRebase', 'TowerTeardown']) {
      expect(agent.tools).toContain(name);
    }
    expect(agent.tools).not.toContain('TowerComplete');
  });

  it('caps the default profile delegation at non-spawning profiles', () => {
    const agent = profile('agent');
    expect(agent.subagents).toEqual(['coder', 'explore', 'plan']);
  });

  it('keeps plan mode entry out of every builtin profile and plan review on the default one', () => {
    for (const builtin of getAgentProfileContributions()) {
      expect(builtin.tools ?? []).not.toContain('EnterPlanMode');
    }
    expect(profile('agent').tools).toContain('ExitPlanMode');
    expect(profile('coder').tools).not.toContain('ExitPlanMode');
  });

  it('uses read-only prompts for explore and plan without dynamic runtime sections', () => {
    const context = { cwd: '/work', agentsMd: 'SENTINEL_AGENTS_BODY' };
    const coderPrompt = profile('coder').renderSystemPrompt(context).text;
    expect(coderPrompt).toContain('# Coding');
    expect(coderPrompt).toContain('Before you call a change done');
    expect(coderPrompt).not.toContain('# Project information');
    expect(coderPrompt).not.toContain('SENTINEL_AGENTS_BODY');

    for (const name of ['explore', 'plan']) {
      const prompt = profile(name).renderSystemPrompt(context).text;
      expect(prompt).not.toContain('# Coding');
      expect(prompt).not.toContain('Before you call a change done');
      expect(prompt).toContain('distinguish confirmed findings from hypotheses');
      expect(prompt).not.toContain('# Project information');
      expect(prompt).not.toContain('SENTINEL_AGENTS_BODY');
    }
  });

  it('renders the explore subagent role once without git-context prompt prefixing', () => {
    const explore = profile('explore');
    const prompt = explore.renderSystemPrompt({}).text;

    expect(prompt.split('You are a subagent;')).toHaveLength(2);
    expect(prompt).not.toContain('<git-context>');
    expect('promptPrefix' in explore).toBe(false);
  });
});
