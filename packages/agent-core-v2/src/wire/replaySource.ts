import type { ContextMessage } from '#/agent/contextMemory/types';
import type { LoopJournalSnapshot } from '#/agent/loop/journal';
import type { TurnUndoProjection } from '#/agent/undo/turnUndo';
import type { WireRecord } from './record';
import type { WireLine } from './tree';
import type { WireRestoreChains } from './wire';

export type ReplayKind = 'raw' | 'active' | 'restorable' | 'journal';

export interface RuntimeSnapshots {
  loop: LoopJournalSnapshot;
  undo: TurnUndoProjection;
}

export interface ReplaySource {
  stream(kind: ReplayKind, signal?: AbortSignal): AsyncIterable<WireLine>;
  withReplayView<T>(run: (view: WireRestoreChains) => T): Promise<T>;
  project<K extends keyof RuntimeSnapshots>(kind: K, fold: (lines: readonly WireLine[]) => RuntimeSnapshots[K]): RuntimeSnapshots[K];
}

export function useReplayView<T>(chains: WireRestoreChains, run: (view: WireRestoreChains) => T): T {
  const { proxy, revoke } = Proxy.revocable(chains, {});
  try {
    return run(proxy);
  } finally {
    revoke();
  }
}

export class ReplayIndex {
  private usage: WireRecord[] | undefined = [];
  readonly delivered = new Set<string>();
  hasSteer = false;
  readonly prompts = new Map<number, string | undefined>();
  readonly injections = new Map<number, string | undefined>();

  constructor(private readonly agentId: string) {}

  releaseUsage(): void {
    this.usage = undefined;
  }

  append(record: WireRecord, line: number): void {
    if (record.type === 'turn.steer') this.hasSteer = true;
    if (record.type === 'turn.prompt') {
      const id = record['promptId'];
      this.prompts.set(line, typeof id === 'string' ? id : undefined);
    }
    if (record.type === 'usage.record' && this.usage) {
      if (this.usage.length >= 1024) this.releaseUsage();
      else this.usage.push(record);
    }
    if (record.type !== 'context.append_message') return;
    const message = record['message'] as ContextMessage | undefined;
    const origin = message?.origin;
    if (origin?.kind === 'injection' && typeof message?.role === 'string' && Array.isArray(message.content)) {
      this.injections.set(line, origin.ownerPromptId);
    }
    if (record['agentId'] !== undefined && record['agentId'] !== this.agentId) return;
    if (origin?.kind === 'task') this.delivered.add(`${origin.taskId}\0${origin.status}\0${origin.notificationId}`);
  }

  journal(types: ReadonlySet<string>): readonly WireRecord[] | undefined {
    if (types.size === 0) return [];
    if (types.size === 1 && types.has('usage.record')) return this.usage?.slice();
    return undefined;
  }
}
