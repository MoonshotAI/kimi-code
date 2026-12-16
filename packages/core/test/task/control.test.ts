import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_TASK_STOP_GRACE_MS, generateTaskId, TaskControl } from '#/task/control';

afterEach(() => {
  vi.useRealTimers();
});

describe('TaskControl', () => {
  it('generates task ids in the wire-compatible format', () => {
    expect(generateTaskId('Bash')).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-z]{8}$/);
    expect(generateTaskId('  ')).toMatch(/^task-[0-9a-z]{8}$/);
    expect(generateTaskId('Agent Swarm')).toMatch(/^agent-swarm-[0-9a-z]{8}$/);
  });

  it('emits started and settled at most once and rejects transitions after settling', () => {
    const started = vi.fn();
    const settled = vi.fn();
    const control = new TaskControl({ taskId: 'task-1', onStarted: started, onSettled: settled });

    expect(control.start()).toBe(true);
    expect(control.start()).toBe(false);
    expect(control.seal()).toBe(true);
    expect(control.seal()).toBe(false);
    expect(control.requestStop('late')).toBe(false);
    expect(control.detach()).toBe(false);
    expect(control.abandon()).toBe(false);
    expect(started).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('abandons automatically after the default two-second stop grace and ignores late transitions', async () => {
    vi.useFakeTimers();
    const abandoned = vi.fn();
    const settled = vi.fn();
    const control = new TaskControl({ taskId: 'task-2', onSettled: settled });
    control.onAbandon(abandoned);
    control.start();

    expect(DEFAULT_TASK_STOP_GRACE_MS).toBe(2_000);
    expect(control.requestStop('halt')).toBe(true);
    expect(control.requestStop('halt again')).toBe(false);
    expect(control.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(abandoned).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(abandoned).toHaveBeenCalledTimes(1);
    expect(control.abandoned).toBe(true);
    expect(control.seal()).toBe(false);
    expect(control.detach()).toBe(false);
    expect(settled).not.toHaveBeenCalled();
  });

  it('clears the grace timer once execution settles within grace', async () => {
    vi.useFakeTimers();
    const abandoned = vi.fn();
    const control = new TaskControl({ taskId: 'task-3', stopGraceMs: 50 });
    control.onAbandon(abandoned);
    control.start();
    control.requestStop('stop');
    expect(control.seal()).toBe(true);

    await vi.advanceTimersByTimeAsync(500);
    expect(abandoned).not.toHaveBeenCalled();
    expect(control.abandoned).toBe(false);
  });

  it('releases deferred resources once in LIFO order on detach and isolates throwing releases', () => {
    const order: string[] = [];
    const control = new TaskControl({ taskId: 'task-4' });
    control.defer(() => {
      order.push('first');
    });
    control.defer(() => {
      order.push('second');
      throw new Error('release failed');
    });
    control.defer(() => {
      order.push('third');
    });

    expect(control.detach()).toBe(true);
    expect(order).toEqual(['third', 'second', 'first']);
    control.releaseResources();
    control.seal();
    expect(order).toEqual(['third', 'second', 'first']);

    control.defer(() => {
      order.push('late');
    });
    expect(order).toEqual(['third', 'second', 'first', 'late']);
  });
});
