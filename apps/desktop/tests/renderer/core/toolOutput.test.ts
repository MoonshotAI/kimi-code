import { describe, expect, it } from 'vitest';

import type { AppTask } from '../../../src/renderer/core/api/types';
import { agentIdFromOutput, parsePlanSavedPath, toAgentMember, toolResultText } from '../../../src/renderer/core/client/toolCalls';

describe('toolResultText', () => {
  it.each([
    { variant: 'has no opening tag', output: 'cat prompt.txt\nBe brief.\n</system>' },
    { variant: 'is a prompt the user wrote', output: '<system>Be brief.</system>' },
  ])('keeps output that ends in a system tag but $variant', ({ output }) => {
    expect(toolResultText(output)).toBe(output);
  });
});

describe('agentIdFromOutput', () => {
  const output = ['task_id: task-9', 'agent_id: agent-7', 'status: running'];

  it('finds the subagent an Agent call started', () => {
    expect(agentIdFromOutput('Agent', output)).toBe('agent-7');
  });

  it('ignores the same text printed by another tool', () => {
    expect(agentIdFromOutput('Bash', output)).toBeUndefined();
  });

  it('does not take an id quoted inside a sentence', () => {
    expect(agentIdFromOutput('Agent', ['The log says agent_id: agent-7'])).toBeUndefined();
  });
});

describe('parsePlanSavedPath', () => {
  it('finds the saved plan, including a path with spaces', () => {
    expect(parsePlanSavedPath(['User approved the plan.', 'Plan saved to: /Users/me/My Plans/a.md', '', '# Plan'])).toBe(
      '/Users/me/My Plans/a.md',
    );
  });

  it('reports no path when the plan was not saved', () => {
    expect(parsePlanSavedPath(['User approved the plan.'])).toBeUndefined();
  });
});

describe('toAgentMember', () => {
  const task: AppTask = {
    id: 'task-1', agentId: 'agent-1', sessionId: 'session-1', kind: 'subagent', description: 'Check links',
    status: 'running', createdAt: '2026-01-01T00:00:00.000Z',
  };

  it.each<{ status: AppTask['status']; subagentPhase: AppTask['subagentPhase']; phase: string }>([
    { status: 'completed', subagentPhase: 'working', phase: 'completed' },
    { status: 'failed', subagentPhase: 'working', phase: 'failed' },
    { status: 'cancelled', subagentPhase: 'suspended', phase: 'cancelled' },
    { status: 'running', subagentPhase: 'suspended', phase: 'suspended' },
    { status: 'running', subagentPhase: undefined, phase: 'working' },
  ])('shows a $status subagent last seen $subagentPhase as $phase', ({ status, subagentPhase, phase }) => {
    expect(toAgentMember({ ...task, status, subagentPhase }).phase).toBe(phase);
  });
});
