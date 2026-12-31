import { ToolInputDisplaySchema } from '@moonshot-ai/kap-server/protocol/display';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import type { AppApprovalRequest } from '../../../src/renderer/core/api/types';
import { buildApprovalBlock } from '../../../src/renderer/core/client/toolCalls';

type Display = z.input<typeof ToolInputDisplaySchema>;

function request(toolName: string, display: Display, extra: Partial<AppApprovalRequest> = {}): AppApprovalRequest {
  return {
    approvalId: 'approval-1', sessionId: 'session-1', toolCallId: 'call-1', toolName, action: `Approve ${toolName}`,
    display: ToolInputDisplaySchema.parse(display),
    ...extra,
  };
}

const bash = (command: string, cwd?: string) => request('Bash', { kind: 'command', command, cwd, language: 'bash' });

describe('approval card shows what the user is about to allow', () => {
  it('shows the full command and where it will run', () => {
    const command = `node build.mjs ${'--flag '.repeat(40)}&& echo done`;
    expect(buildApprovalBlock(bash(command, '/work/app'))).toMatchObject({ kind: 'shell', command, cwd: '/work/app' });
  });

  it('warns about a destructive command and stays quiet for an ordinary one', () => {
    expect(buildApprovalBlock(bash('rm -rf build'))).toMatchObject({ kind: 'shell', danger: 'rm -rf' });
    expect(buildApprovalBlock(bash('ls build'))).toMatchObject({ kind: 'shell', danger: undefined });
  });

  it('shows the content a write will put on disk', () => {
    expect(
      buildApprovalBlock(request('Write', { kind: 'file_io', operation: 'write', path: '/work/a.ts', content: 'export {};\n' })),
    ).toEqual({ kind: 'file', path: '/work/a.ts', content: 'export {};\n' });
  });

  it('shows an empty write as a file, not as a bare operation', () => {
    expect(
      buildApprovalBlock(request('Write', { kind: 'file_io', operation: 'write', path: '/work/empty', content: '' })),
    ).toEqual({ kind: 'file', path: '/work/empty', content: '' });
  });

  it('shows an edit as the removed and added lines', () => {
    const block = buildApprovalBlock(request('Edit', {
      kind: 'file_io', operation: 'edit', path: '/work/a.ts',
      before: 'const retries = 1;\nrun();', after: 'const retries = 3;\nrun();',
    }));
    expect(block).toMatchObject({ kind: 'diff', path: '/work/a.ts' });
    if (block.kind !== 'diff') throw new Error('Expected a diff approval');
    const texts = (type: string) => block.diff.filter((line) => line.type === type).map((line) => line.text);
    expect(texts('del')).toEqual(['const retries = 1;']);
    expect(texts('add')).toEqual(['const retries = 3;']);
  });

  it('shows an edit that only deletes text', () => {
    const block = buildApprovalBlock(request('Edit', {
      kind: 'file_io', operation: 'edit', path: '/work/a.ts', before: 'dropTables();', after: '',
    }));
    if (block.kind !== 'diff') throw new Error('Expected a diff approval');
    expect(block.diff.filter((line) => line.type === 'del').map((line) => line.text)).toEqual(['dropTables();']);
  });

  it.each<{ operation: 'read' | 'glob' | 'grep'; tool: string; detail?: string }>([
    { operation: 'read', tool: 'Read' },
    { operation: 'glob', tool: 'Glob', detail: 'pattern: **/*.env' },
    { operation: 'grep', tool: 'Grep' },
  ])('names the path and operation of a $operation', ({ operation, tool, detail }) => {
    expect(buildApprovalBlock(request(tool, { kind: 'file_io', operation, path: '/outside/project', detail }))).toEqual({
      kind: 'fileop', op: operation, path: '/outside/project', detail, tool,
    });
  });

  it('shows the address a fetch will open', () => {
    expect(buildApprovalBlock(request('FetchURL', { kind: 'url_fetch', url: 'https://example.com/a?b=c' }))).toMatchObject({
      kind: 'url', url: 'https://example.com/a?b=c',
    });
  });

  it('shows the words a web search will send', () => {
    expect(buildApprovalBlock(request('WebSearch', { kind: 'search', query: 'internal codename' }))).toMatchObject({
      kind: 'search', query: 'internal codename',
    });
  });

  it('lists every todo with its status', () => {
    const items = [{ title: 'Read the log', status: 'done' }, { title: 'Fix the parser', status: 'in_progress' }];
    expect(buildApprovalBlock(request('TodoList', { kind: 'todo_list', items }))).toEqual({ kind: 'todo', items });
  });
});

describe('approval card names what the agent is about to start', () => {
  it.each<{ asked: string; tool: string; display: Display; card: unknown }>([
    {
      asked: 'a skill with arguments', tool: 'Skill',
      display: { kind: 'skill_call', skill_name: 'deploy-prod', args: '--force' },
      card: { kind: 'invocation', target: 'skill', name: 'deploy-prod', description: '--force' },
    },
    {
      asked: 'a skill without arguments', tool: 'Skill',
      display: { kind: 'skill_call', skill_name: 'deploy-prod' },
      card: { kind: 'invocation', target: 'skill', name: 'deploy-prod', description: undefined },
    },
    {
      asked: 'a subagent and its task', tool: 'Agent',
      display: { kind: 'agent_call', agent_name: 'coder', prompt: 'Delete the old branches', background: true },
      card: { kind: 'invocation', target: 'agent', name: 'coder', description: 'Delete the old branches' },
    },
    {
      asked: 'a goal and when it is done', tool: 'CreateGoal',
      display: { kind: 'goal_start', objective: 'Drop the unused tables', completionCriterion: 'CI is green', mode: 'manual' },
      card: { kind: 'goal', objective: 'Drop the unused tables', completionCriterion: 'CI is green' },
    },
    {
      asked: 'a goal without a completion criterion', tool: 'CreateGoal',
      display: { kind: 'goal_start', objective: 'Drop the unused tables', mode: 'yolo' },
      card: { kind: 'goal', objective: 'Drop the unused tables', completionCriterion: undefined },
    },
  ])('shows $asked', ({ tool, display, card }) => {
    expect(buildApprovalBlock(request(tool, display))).toEqual(card);
  });

  it('has a card for every request the engine can describe, except those that only carry an action', () => {
    const samples: Record<Display['kind'], Display> = {
      command: { kind: 'command', command: 'ls' },
      file_io: { kind: 'file_io', operation: 'read', path: '/work/a.ts' },
      diff: { kind: 'diff', path: '/work/a.ts', before: 'a', after: 'b' },
      search: { kind: 'search', query: 'kimi' },
      url_fetch: { kind: 'url_fetch', url: 'https://example.com' },
      agent_call: { kind: 'agent_call', agent_name: 'coder', prompt: 'Check links' },
      skill_call: { kind: 'skill_call', skill_name: 'review' },
      todo_list: { kind: 'todo_list', items: [] },
      task: { kind: 'task', task_id: 'task-1', status: 'running', description: 'Build' },
      task_stop: { kind: 'task_stop', task_id: 'task-1', task_description: 'Build' },
      plan_review: { kind: 'plan_review', plan: '# Plan' },
      goal_start: { kind: 'goal_start', objective: 'Ship it', mode: 'manual' },
      generic: { kind: 'generic', summary: 'Approve' },
    };
    const kinds = ToolInputDisplaySchema.options.map((option) => option.shape.kind.value);
    expect(Object.keys(samples).toSorted()).toEqual(kinds.toSorted());
    const actionOnly = kinds.filter((kind) => buildApprovalBlock(request('Tool', samples[kind])).kind === 'generic');
    expect(actionOnly.toSorted()).toEqual(['generic', 'task', 'task_stop']);
  });
});

describe('plan review card', () => {
  const plan = '# Plan\n\n1. Move the cache';

  it('offers every approach the model proposed, in order', () => {
    const options = [
      { label: 'Rewrite', description: 'Slower, cleaner' },
      { label: 'Patch', description: 'Faster' },
    ];
    expect(
      buildApprovalBlock(request('ExitPlanMode', { kind: 'plan_review', plan, path: '/plans/cache.md', options })),
    ).toEqual({ kind: 'plan_review', plan, path: '/plans/cache.md', options });
  });

  it('shows a plan without alternatives as a plain approval', () => {
    expect(buildApprovalBlock(request('ExitPlanMode', { kind: 'plan_review', plan }))).toEqual({
      kind: 'plan_review', plan, path: undefined, options: undefined,
    });
  });
});

describe('automatic review verdict', () => {
  it.each<NonNullable<AppApprovalRequest['approvalDetail']>>([
    { outcome: 'escalated', risk: 'high', reason: 'Deletes files outside the project' },
    { outcome: 'failed', reason: 'The reviewer timed out' },
  ])('keeps the $outcome reason next to the command it is about', (approvalDetail) => {
    expect(buildApprovalBlock({ ...bash('rm -rf ../other'), approvalDetail })).toMatchObject({
      kind: 'shell', command: 'rm -rf ../other', review: approvalDetail,
    });
  });
});
