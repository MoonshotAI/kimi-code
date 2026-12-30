import { afterEach, expect, it } from 'vitest';
import type { AppProjectThread, SessionTask } from '../../../src/renderer/core/api';
import { projectRequestThread } from '../../../src/renderer/client/composables/projectRequests';
import { tasksStore } from '../../../src/renderer/client/stores/tasks';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

afterEach(() => { projectActions().resetProjects(); tasksStore().resetTasks(); });

const helper = (agentId: string) => ({ taskId: `task-${agentId}`, kind: 'subagent', state: 'running', agentId }) as SessionTask;

it('finds the thread behind a request, also through helpers of helpers', () => {
  projectActions().setSessionThreads('s1', [{ id: 't1' }] as AppProjectThread[]);
  tasksStore().upsertTask('s1', 't1', helper('a'));
  tasksStore().upsertTask('s1', 'a', helper('b'));
  tasksStore().upsertTask('s1', 'main', helper('c'));
  tasksStore().upsertTask('s1', 'loop-1', helper('loop-2'));
  tasksStore().upsertTask('s1', 'loop-2', helper('loop-1'));

  expect(['t1', 'a', 'b'].map((id) => projectRequestThread('s1', id))).toEqual(['t1', 't1', 't1']);
  expect(['c', 'unknown', 'loop-1'].map((id) => projectRequestThread('s1', id))).toEqual([undefined, undefined, undefined]);
});
