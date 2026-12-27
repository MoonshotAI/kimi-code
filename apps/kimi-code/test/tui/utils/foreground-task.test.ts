import type { BackgroundTaskInfo } from '@moonshot-ai/kimi-code-sdk';
import { describe, expect, it } from 'vitest';

import { pickForegroundTasks } from '@/tui/utils/foreground-task';

function task(overrides: Partial<BackgroundTaskInfo> = {}): BackgroundTaskInfo {
  return {
    taskId: 'bash-aaaaaaaa',
    kind: 'process',
    command: 'sleep 10',
    description: 'Bash: sleep 10',
    status: 'running',
    detached: false,
    pid: 1234,
    exitCode: null,
    startedAt: 1000,
    endedAt: null,
    ...overrides,
  } as BackgroundTaskInfo;
}

describe('pickForegroundTasks', () => {
  it('returns all foreground running tasks, most recently started first', () => {
    const a = task({ taskId: 'bash-a', startedAt: 1000 });
    const b = task({ taskId: 'agent-b', kind: 'agent', startedAt: 3000 });
    const c = task({ taskId: 'bash-c', startedAt: 2000 });
    expect(pickForegroundTasks([a, b, c]).map((t) => t.taskId)).toEqual([
      'agent-b',
      'bash-c',
      'bash-a',
    ]);
  });

  it('excludes detached, terminal, and question tasks', () => {
    const fg = task({ taskId: 'bash-fg' });
    const detached = task({ taskId: 'bash-bg', detached: true });
    const done = task({ taskId: 'bash-done', status: 'completed' });
    const question = task({ taskId: 'q', kind: 'question' } as Partial<BackgroundTaskInfo>);
    expect(pickForegroundTasks([fg, detached, done, question]).map((t) => t.taskId)).toEqual([
      'bash-fg',
    ]);
  });

  it('excludes killed foreground tasks', () => {
    const fg = task({ taskId: 'bash-fg', startedAt: 1000 });
    const killed = task({ taskId: 'bash-killed', status: 'killed', startedAt: 2000 });
    expect(pickForegroundTasks([fg, killed]).map((t) => t.taskId)).toEqual(['bash-fg']);
  });

  it('returns an empty array when nothing matches', () => {
    expect(pickForegroundTasks([task({ detached: true })])).toEqual([]);
  });
});
