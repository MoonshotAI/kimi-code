import type { ContextMessage } from '#/agent/contextMemory/types';
import type { WireRecord } from './record';
import type { WireLine } from './tree';
import type { WireRestoreChains } from './wire';

export type ReplayKind = 'raw' | 'active' | 'restorable' | 'journal';

export interface ReplaySource {
  stream(kind: ReplayKind, signal?: AbortSignal): AsyncIterable<WireLine>;
  withReplayView<T>(run: (view: WireRestoreChains) => T): Promise<T>;
  project<T>(kind: 'loop' | 'undo', fold: (lines: readonly WireLine[]) => T): T;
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

  constructor(private readonly agentId: string) {}

  releaseUsage(): void {
    this.usage = undefined;
  }

  append(record: WireRecord): void {
    if (record.type === 'usage.record' && this.usage) {
      if (this.usage.length >= 1024) this.releaseUsage();
      else this.usage.push(record);
    }
    if (record.type !== 'context.append_message') return;
    if (record['agentId'] !== undefined && record['agentId'] !== this.agentId) return;
    const origin = (record['message'] as ContextMessage | undefined)?.origin;
    if (origin?.kind === 'task') this.delivered.add(`${origin.taskId}\0${origin.status}\0${origin.notificationId}`);
  }

  journal(types: ReadonlySet<string>): readonly WireRecord[] | undefined {
    if (types.size === 0) return [];
    if (types.size === 1 && types.has('usage.record')) return this.usage?.slice();
    return undefined;
  }
}
