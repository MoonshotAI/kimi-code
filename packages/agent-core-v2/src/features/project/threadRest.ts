import type { ProjectThreadRecord, ProjectThreadStatus, ThreadTurnEnd } from './projectTypes';
import { turnStepOf } from './threadReport';

/**
 * What a thread goes back to when something temporary is over: a message that woke it was withdrawn before its
 * turn began, also during a compaction, or a question of the thread or of one of its helpers was answered.
 */
export interface ThreadRest {
  readonly status: ProjectThreadStatus;
  readonly statusNote?: string;
  readonly waitReason?: ProjectThreadRecord['waitReason'];
  /** What waits in its queue stays there. */
  readonly parked?: boolean;
  readonly continueTurn?: 'interrupted' | 'retry';
  /** What waits to start a turn; empty while only a question hides the rest. */
  readonly wokenBy: readonly string[];
}

const PARKED: ReadonlySet<ProjectThreadStatus> = new Set(['interrupted', 'stopped', 'done']);

/** In these the queue waits for a new message, a retry or "Continue". */
export function isParkedStatus(status: ProjectThreadStatus): boolean {
  return PARKED.has(status);
}

/** Without a word of the thread or the coordinator about it, the last turn decides. */
export function statusAfterTurn(turn: ThreadTurnEnd | undefined): ProjectThreadStatus {
  switch (turn?.outcome) {
    case 'failed':
    case 'stopped':
    case 'interrupted':
      return turn.outcome;
    case 'blocked':
      return 'waiting_on_you';
    default:
      return 'idle';
  }
}

/**
 * A stored thread once the app that wrote it is gone: its turn was cut off, and nobody can answer its questions.
 * A copy in a forked session has no queue either.
 */
export function threadAfterQuit(
  thread: ProjectThreadRecord,
  file: { readonly running: ReadonlySet<string>; readonly resting: Readonly<Record<string, ThreadRest>> },
  copied: boolean,
): ProjectThreadRecord {
  if (thread.status === 'working' || file.running.has(thread.id)) return interrupted(thread);
  const rest = file.resting[thread.id];
  if (rest === undefined) return copied && thread.status === 'queued' ? interrupted(thread) : thread;
  if (!copied && rest.wokenBy.length > 0) {
    return thread.status === 'queued'
      ? thread
      : { ...thread, status: 'queued', statusNote: undefined, waitReason: { kind: 'slot' } };
  }
  if (copied && rest.status === 'queued') return interrupted(thread);
  return { ...thread, status: rest.status, statusNote: rest.statusNote, waitReason: rest.waitReason };
}

function interrupted(thread: ProjectThreadRecord): ProjectThreadRecord {
  return {
    ...thread,
    status: 'interrupted',
    statusNote: undefined,
    waitReason: undefined,
    lastTurn: { outcome: 'interrupted', by: 'app', ...turnStepOf(thread.turnProgress), at: thread.updatedAt },
  };
}
