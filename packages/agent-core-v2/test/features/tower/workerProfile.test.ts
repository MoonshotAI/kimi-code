import { describe, expect, it } from 'vitest';

import { getAgentProfileContributions } from '#/features/agentProfile/catalog/contribution';
import { isToolActive } from '#/features/permission/agent/toolPolicy/evaluate';
import {
  intersectTowerWorkerToolPolicy,
  TOWER_WORKER_PROFILE_DEF,
} from '#/features/tower/workerProfile';
import { TOWER_WORKER_EXECUTION_TOOL_NAMES } from '#/features/tower/tower';
import '#/session/agentLifecycle/profile/profiles';

function builtinProfile(name: string) {
  const found = getAgentProfileContributions().find((p) => p.name === name);
  expect(found, `builtin profile "${name}" is registered`).toBeDefined();
  return found!;
}

describe('tower-worker profile', () => {
  it('gives tower-worker the coder tools (minus Agent, AgentSwarm, and NotifyUser) plus TowerExec and its worker sandbox ops', () => {
    const coder = builtinProfile('coder');
    const tools = TOWER_WORKER_PROFILE_DEF.tools ?? [];

    for (const name of coder.tools ?? []) {
      if (name === 'Agent' || name === 'AgentSwarm' || name === 'NotifyUser') continue;
      expect(tools).toContain(name);
    }
    expect(tools).not.toContain('Agent');
    expect(tools).not.toContain('AgentSwarm');
    expect(tools).not.toContain('NotifyUser');
    for (const name of [
      'TowerExec',
      'TowerComplete',
      'TowerSend',
      'TowerFinding',
      'TowerReview',
      'TowerMission',
    ]) {
      expect(tools).toContain(name);
    }
    for (const name of ['TowerInit', 'TowerPlan', 'TowerSpawn', 'TowerMerge', 'TowerRebase', 'TowerTeardown', 'TowerInbox', 'TowerStatus']) {
      expect(tools).not.toContain(name);
    }
  });

  it('leaves plan mode tools out of the worker profile', () => {
    const tools = TOWER_WORKER_PROFILE_DEF.tools ?? [];

    expect(tools).not.toContain('EnterPlanMode');
    expect(tools).not.toContain('ExitPlanMode');
  });

  it('keeps the coder whenToUse', () => {
    const coder = builtinProfile('coder');
    expect(TOWER_WORKER_PROFILE_DEF.whenToUse).toBe(coder.whenToUse);
  });
});

describe('intersectTowerWorkerToolPolicy', () => {
  const workerPolicy = {
    activeToolNames: TOWER_WORKER_PROFILE_DEF.tools,
    disallowedTools: [],
  };
  const isAllowed = (
    policy: { activeToolNames?: readonly string[]; disallowedTools?: readonly string[] },
    name: string,
  ): boolean =>
    isToolActive(
      { tools: policy.activeToolNames, disallowedTools: policy.disallowedTools },
      name,
      name.startsWith('mcp__') ? 'mcp' : 'builtin',
    );

  it('keeps the default worker tools when the caller profile has no restrictions beyond defaults', () => {
    const result = intersectTowerWorkerToolPolicy(
      { activeToolNames: builtinProfile('agent').tools, disallowedTools: [] },
      workerPolicy,
    );

    expect(result).toEqual({ activeToolNames: TOWER_WORKER_PROFILE_DEF.tools, disallowedTools: [] });
  });

  it('inherits caller disallowedTools when the caller has no tools allowlist', () => {
    const result = intersectTowerWorkerToolPolicy(
      { activeToolNames: undefined, disallowedTools: ['Bash', 'Write', 'Edit', 'mcp__github__*'] },
      workerPolicy,
    );

    expect(result.activeToolNames).toBe(TOWER_WORKER_PROFILE_DEF.tools);
    expect(result.disallowedTools).toEqual(['Bash', 'Write', 'Edit', 'mcp__github__*']);
    for (const name of ['Bash', 'Write', 'Edit', 'mcp__github__issue_create']) {
      expect(isAllowed(result, name), name).toBe(false);
    }
    for (const name of ['Read', 'Grep', 'TowerExec', 'mcp__gitlab__search']) {
      expect(isAllowed(result, name), name).toBe(true);
    }
  });

  it('unions disallowedTools without duplicates and applies them to tower protocol tools too', () => {
    const result = intersectTowerWorkerToolPolicy(
      { disallowedTools: ['Bash', 'TowerExec'] },
      { activeToolNames: TOWER_WORKER_PROFILE_DEF.tools, disallowedTools: ['Bash', 'TaskStop'] },
    );

    expect(result.disallowedTools).toEqual(['Bash', 'TaskStop', 'TowerExec']);
    expect(isAllowed(result, 'TowerExec')).toBe(false);
    expect(isAllowed(result, 'TaskStop')).toBe(false);
  });

  it('intersects builtin allowlists while keeping tower protocol tools for coordination', () => {
    const result = intersectTowerWorkerToolPolicy(
      { activeToolNames: ['Read', 'Grep', 'TowerExec', 'mcp__github__*'] },
      workerPolicy,
    );

    for (const name of ['Bash', 'Write', 'Edit', 'Glob', 'Skill', 'mcp__gitlab__search']) {
      expect(isAllowed(result, name), name).toBe(false);
    }
    for (const name of [
      'Read',
      'Grep',
      'TowerExec',
      'TowerComplete',
      'TowerSend',
      'mcp__github__issue_read',
    ]) {
      expect(isAllowed(result, name), name).toBe(true);
    }
    expect(result.disallowedTools).toEqual([]);
  });

  it('gives a tools: [] caller only tower protocol tools, and allows disabling those via disallowedTools', () => {
    const result = intersectTowerWorkerToolPolicy(
      { activeToolNames: [], disallowedTools: ['TowerSpawn'] },
      workerPolicy,
    );

    expect([...result.activeToolNames!].toSorted()).toEqual(
      [...TOWER_WORKER_EXECUTION_TOOL_NAMES].toSorted(),
    );
    expect(isAllowed(result, 'Bash')).toBe(false);
    expect(isAllowed(result, 'Read')).toBe(false);
    expect(isAllowed(result, 'TowerExec')).toBe(true);
  });

  it('narrows worker MCP allowlists to the caller MCP patterns instead of keeping mcp__*', () => {
    const result = intersectTowerWorkerToolPolicy(
      { activeToolNames: ['Read', 'mcp__docs__*', 'mcp__github__issue_read'] },
      workerPolicy,
    );

    expect(result.activeToolNames).not.toContain('mcp__*');
    expect(isAllowed(result, 'mcp__docs__search')).toBe(true);
    expect(isAllowed(result, 'mcp__github__issue_read')).toBe(true);
    expect(isAllowed(result, 'mcp__github__issue_create')).toBe(false);
    expect(isAllowed(result, 'mcp__other__tool')).toBe(false);
  });
});
