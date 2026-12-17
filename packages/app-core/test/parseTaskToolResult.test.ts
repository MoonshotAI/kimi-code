import { describe, expect, it } from 'vitest';
import { parseTaskListResult, parseTaskOutputResult, parseTaskStopResult } from '../src/lib/parseTaskToolResult';

describe('parseTaskListResult', () => {
  it('parses task blocks separated by ---', () => {
    const r = parseTaskListResult([
      'active_background_tasks: 2\ntask_id: bash-1\nkind: process\ndescription: dev server\nstatus: running\ncommand: pnpm dev\n---\ntask_id: agent-2\nkind: agent\ndescription: explore\nstatus: running',
    ]);
    expect(r).toEqual({
      activeOnly: true,
      count: 2,
      tasks: [
        { task_id: 'bash-1', kind: 'process', description: 'dev server', status: 'running', command: 'pnpm dev' },
        { task_id: 'agent-2', kind: 'agent', description: 'explore', status: 'running' },
      ],
    });
  });

  it('handles an empty list', () => {
    expect(parseTaskListResult(['background_tasks: 0', 'No background tasks found.'])).toEqual({
      activeOnly: false,
      count: 0,
      tasks: [],
    });
  });

  it('rejects other output', () => {
    expect(parseTaskListResult(['Task not found: x'])).toBeNull();
  });
});

describe('parseTaskOutputResult', () => {
  it('splits fields from the output preview', () => {
    const r = parseTaskOutputResult([
      'retrieval_status: success\ntask_id: bash-1\nkind: process\ndescription: build\nstatus: completed\nexit_code: 0\n\n[output]\nline 1\nline 2\n',
    ]);
    expect(r?.fields).toMatchObject({ task_id: 'bash-1', status: 'completed', exit_code: '0' });
    expect(r?.output).toEqual(['line 1', 'line 2']);
    expect(r?.truncated).toBe(false);
  });

  it('marks truncation and empty previews', () => {
    const r = parseTaskOutputResult([
      'task_id: bash-1\nstatus: running\n\n[Truncated. Full output: /tmp/x.log]\n[output]\n[no output available]',
    ]);
    expect(r?.truncated).toBe(true);
    expect(r?.output).toEqual([]);
  });

  it('preserves task metadata under the wait header in the incremental format', () => {
    const r = parseTaskOutputResult([
      [
        'output_status: completed',
        'retrieval_status: success',
        'task_id: bash-1',
        'waited_ms: 1200',
        'timeout_ms: 30000',
        '',
        '[finished]',
        'Wall time: 1.2s',
        'started_at: 2026-12-20T00:00:00.000Z',
        'ended_at: 2026-12-20T00:00:01.200Z',
        'task_id: bash-1',
        'description: nightly build',
        'status: failed',
        'timeout_ms: 600000',
        'kind: process',
        'command: pnpm build',
        'pid: 4242',
        'exit_code: 1',
        'stop_reason: boom',
        'output_path: /tmp/x.log',
        'output_size_bytes: 4',
        '',
        '[new_output] (bytes 0..4, new since last check)',
        'err\n',
      ].join('\n'),
    ]);
    expect(r?.fields).toMatchObject({
      task_id: 'bash-1',
      output_status: 'completed',
      description: 'nightly build',
      status: 'failed',
      kind: 'process',
      command: 'pnpm build',
      pid: '4242',
      exit_code: '1',
      stop_reason: 'boom',
      output_path: '/tmp/x.log',
    });
    expect(r?.fields.timeout_ms?.trim()).toBe('30000');
    expect(r?.output).toEqual(['err']);
  });
});

describe('parseTaskStopResult', () => {
  it('reads the stop fields', () => {
    expect(parseTaskStopResult(['task_id: bash-1\nstatus: killed\nreason: no longer needed'])).toEqual({
      task_id: 'bash-1',
      status: 'killed',
      reason: 'no longer needed',
    });
  });

  it('rejects errors', () => {
    expect(parseTaskStopResult(['Failed to stop task: bash-1'])).toBeNull();
  });
});
