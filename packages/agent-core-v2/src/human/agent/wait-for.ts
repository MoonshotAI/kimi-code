import type { TaskWaitInput, TaskWaitOutcome } from '#human/tool/executor';
import { createToolMachine } from '#/tool/machine';
import { waitFor, type ActorRefFrom } from '#/xstate2';

export type ToolActorRef = ActorRefFrom<ReturnType<typeof createToolMachine>>;

export interface WaitForTimers {
  setTimeout(callback: () => void, timeoutMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

const SYSTEM_WAIT_FOR_TIMERS: WaitForTimers = {
  setTimeout: (callback, timeoutMs) => {
    globalThis.setTimeout(() => {
      callback();
    }, timeoutMs);
  },
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

interface WaitForTarget {
  id: string;
  ref: ToolActorRef;
}

interface AgentSnapshotSource {
  getSnapshot(): {
    context: {
      background: Record<string, { ref: ToolActorRef }>;
    };
  };
}

export function createWaitForTasks(
  self: AgentSnapshotSource,
  timers?: WaitForTimers,
): (input: TaskWaitInput) => Promise<TaskWaitOutcome> {
  const hostTimers = timers ?? SYSTEM_WAIT_FOR_TIMERS;
  return async ({ taskId, timeoutMs }) => {
    const { background } = self.getSnapshot().context;
    const targets: WaitForTarget[] = [];
    const unknown: string[] = [];
    const ids = taskId === undefined ? Object.keys(background) : [taskId];
    for (const id of ids) {
      const ref = background[id]?.ref;
      if (ref === undefined) {
        unknown.push(id);
      } else {
        targets.push({ id, ref });
      }
    }
    if (targets.length === 0) {
      return { completed: [], running: [], unknown, timedOut: false };
    }
    const waitForAny = () =>
      Promise.any(
        targets.map(({ ref }) =>
          waitFor(ref, (snapshot) => snapshot.status === 'done').catch(() => undefined),
        ),
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = hostTimers.setTimeout(() => {
        resolve('timeout');
      }, timeoutMs) as ReturnType<typeof setTimeout>;
    });
    const timedOut =
      (await Promise.race([waitForAny().then(() => 'done' as const), timeout])) === 'timeout';
    if (timer !== undefined) hostTimers.clearTimeout(timer);
    const completed = targets
      .filter(({ ref }) => ref.getSnapshot().status === 'done')
      .map(({ id }) => id);
    const running = targets
      .filter(({ ref }) => ref.getSnapshot().status !== 'done')
      .map(({ id }) => id);
    return { completed, running, unknown, timedOut };
  };
}
