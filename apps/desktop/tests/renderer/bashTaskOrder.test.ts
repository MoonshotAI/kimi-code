import { describe, expect, it } from 'vitest';
import type { TaskItem } from '../../src/renderer/types';
import { sortBashTasks } from '../../src/renderer/lib/bashTaskOrder';

function task(id: string, state: TaskItem['state'], createdAt?: string, completedAt?: string): TaskItem {
  return { id, name: id, kind: 'bash', state, timing: '', runInBackground: true, createdAt, completedAt };
}

describe('sortBashTasks', () => {
  it('puts running tasks first by newest start, then finished tasks by newest completion without mutating input', () => {
    const input = [
      task('dev-old-running', 'run', '2026-12-18T10:00:00Z'),
      task('lint', 'done', '2026-12-18T10:02:00Z', '2026-12-18T10:02:15Z'),
      task('logs-new-running', 'run', '2026-12-18T10:12:00Z'),
      task('build-started-last', 'done', '2026-12-18T10:20:00Z', '2026-12-18T10:20:30Z'),
      task('typecheck-finished-last', 'done', '2026-12-18T10:05:00Z', '2026-12-18T10:21:00Z'),
      task('no-timestamps', 'done', 'not-a-date', ''),
    ];
    const before = input.map((t) => t.id);

    const sorted = sortBashTasks(input);

    expect(sorted.map((t) => t.id)).toEqual([
      'logs-new-running',
      'dev-old-running',
      'typecheck-finished-last',
      'build-started-last',
      'lint',
      'no-timestamps',
    ]);
    expect(input.map((t) => t.id)).toEqual(before);
  });

  it('falls back to start time when completion time is missing and keeps arrival order on ties', () => {
    const input = [
      task('done-no-end-a', 'done', '2026-12-18T10:03:00Z'),
      task('done-no-end-b', 'done', '2026-12-18T10:03:00Z'),
      task('running-no-start', 'run'),
    ];
    expect(sortBashTasks(input).map((t) => t.id)).toEqual([
      'running-no-start',
      'done-no-end-a',
      'done-no-end-b',
    ]);
  });
});
