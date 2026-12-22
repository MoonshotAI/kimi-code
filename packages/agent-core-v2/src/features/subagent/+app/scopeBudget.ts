import { MAX_EVICT_ATTEMPTS } from '../session/+retiredScopes';

const SESSION_LIMIT = 128 * 1024 ** 2;
const PROCESS_LIMIT = 384 * 1024 ** 2;

export interface ScopeKey {
  agentId: string;
  generation: number;
}

interface Weight extends ScopeKey {
  bytes: number | undefined;
  pending: boolean;
}

type Blocker = 'lease' | 'loop' | 'interaction' | 'tool' | 'compaction' | 'unavailable';

export interface ScopeOwner {
  capacity: number;
  timeoutMs: number;
  blocked(item: ScopeKey): Blocker | undefined;
  flush(item: Weight): Promise<number | undefined>;
  remove(item: ScopeKey): Promise<void>;
  warn(message: string, details: Record<string, unknown>): void;
}

function id({ agentId, generation }: ScopeKey): string {
  return `${generation}:${agentId}`;
}

interface Candidate extends Weight {
  owner: ScopeOwner & { flushing: Set<string> };
  attempts: number;
  phase: 'ready' | 'flush' | 'slow' | 'remove' | 'closing' | 'debt';
  blocker?: Blocker;
}

export class ScopeBudget {
  private readonly entries = new Set<Candidate>();
  private scheduled = false;
  private removing = 0;
  private readonly waiters = new Set<() => void>();

  drain(): Promise<void> {
    if (this.idle) return Promise.resolve();
    return new Promise((resolve) => this.waiters.add(resolve));
  }

  private get idle(): boolean {
    if (this.scheduled || this.removing) return false;
    for (const item of this.entries) if (item.phase === 'flush') return false;
    return true;
  }

  register(callbacks: ScopeOwner) {
    const owner = { ...callbacks, flushing: new Set<string>() };
    const entries = new Map<string, Candidate>();
    let disposed = false;
    const find = (key: ScopeKey) => entries.get(id(key));
    const forget = (key: ScopeKey) => {
      const item = find(key);
      if (!item) return;
      entries.delete(id(item));
      this.entries.delete(item);
      this.schedule();
    };
    return {
      retire: (weight: Weight) => {
        if (disposed || find(weight)) return;
        const item: Candidate = { ...weight, owner, attempts: 0, phase: 'ready' };
        entries.set(id(item), item);
        this.entries.add(item);
        this.schedule();
      },
      revive: (key: ScopeKey) => {
        const item = find(key);
        if (item && item.phase !== 'closing' && item.phase !== 'remove') forget(key);
      },
      willClose: (key: ScopeKey) => {
        const item = find(key);
        if (item) item.phase = 'closing';
      },
      didClose: forget,
      wake: () => this.schedule(),
      dispose: () => {
        disposed = true;
        for (const item of entries.values()) this.entries.delete(item);
        entries.clear();
        this.schedule();
      },
    };
  }

  snapshot() {
    const totals = { bytes: 0, count: 0, exemptBytes: 0, exempt: 0, unknown: 0, pending: 0, debt: 0 };
    const byState: Record<string, { count: number; bytes: number }> = {};
    for (const item of this.entries) {
      if (item.bytes === undefined) totals.unknown++;
      if (item.pending) totals.pending++;
      if (item.phase === 'debt') totals.debt++;
      if (item.owner.capacity === 0) {
        totals.exempt++;
        if (item.bytes !== undefined) totals.exemptBytes += item.bytes;
        continue;
      }
      totals.count++;
      const state = item.blocker ?? item.phase;
      const group = (byState[state] ??= { count: 0, bytes: 0 });
      group.count++;
      if (item.bytes !== undefined) {
        totals.bytes += item.bytes;
        group.bytes += item.bytes;
      }
    }
    return { ...totals, byState };
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      while (this.removing < 2) {
        const next = this.next();
        if (!next) break;
        void this.reclaim(next);
      }
      if (this.waiters.size && this.idle) {
        for (const resolve of this.waiters) resolve();
        this.waiters.clear();
      }
    });
  }

  private next(): Candidate | undefined {
    const sessions = new Map<ScopeOwner, { count: number; bytes: number }>();
    let total = 0;
    let slots = this.removing;
    for (const item of this.entries) {
      if (item.phase === 'flush') slots++;
      if (item.phase !== 'ready' && item.phase !== 'debt' && item.phase !== 'slow') continue;
      if (!item.owner.capacity || (item.bytes !== undefined && item.bytes > SESSION_LIMIT)) continue;
      const usage = sessions.get(item.owner) ?? { count: 0, bytes: 0 };
      sessions.set(item.owner, usage);
      usage.count++;
      if (item.bytes !== undefined) {
        usage.bytes += item.bytes;
        total += item.bytes;
      }
    }
    if (slots >= 2) return;
    let global: Candidate | undefined;
    for (const item of this.entries) {
      if (item.phase !== 'ready' || item.owner.flushing.has(id(item))) continue;
      const { owner, bytes, pending } = item;
      const usage = sessions.get(owner);
      const local =
        bytes === undefined ||
        pending ||
        bytes > SESSION_LIMIT ||
        (usage && (usage.count > owner.capacity || usage.bytes > SESSION_LIMIT));
      if (!owner.capacity && bytes !== undefined && !pending) continue;
      if (!local && (total <= PROCESS_LIMIT || global)) continue;
      item.blocker = owner.blocked(item);
      if (item.blocker) continue;
      if (local) return item;
      global = item;
    }
    return global;
  }

  private async reclaim(item: Candidate): Promise<void> {
    const { owner, agentId, generation } = item;
    let operation: 'flush' | 'remove' = 'flush';
    const monitor = () =>
      setTimeout(() => {
        if (!this.entries.has(item)) return;
        owner.warn('subagent scope eviction timed out', { agentId, generation, operation });
        if (item.phase === 'flush') {
          item.phase = 'slow';
          this.schedule();
        }
      }, owner.timeoutMs);
    item.phase = 'flush';
    let timer = monitor();
    try {
      const key = id(item);
      owner.flushing.add(key);
      const bytes = await owner.flush(item).finally(() => {
        owner.flushing.delete(key);
      });
      if (!this.entries.has(item) || this.closing(item)) return;
      if (bytes === undefined) throw new Error('Unknown subagent wire length');
      item.bytes = bytes;
      item.pending = false;
      item.phase = 'ready';
      if (this.next() !== item) return;
      clearTimeout(timer);
      operation = 'remove';
      timer = monitor();
      this.removing++;
      item.phase = 'remove';
      await owner.remove(item);
      item.phase = 'closing';
    } catch (error) {
      if (!this.entries.has(item) || this.closing(item)) return;
      item.phase = ++item.attempts >= MAX_EVICT_ATTEMPTS ? 'debt' : 'ready';
      owner.warn('subagent scope eviction failed', {
        agentId,
        generation,
        operation,
        attempts: item.attempts,
        error,
      });
    } finally {
      clearTimeout(timer);
      if (operation === 'remove') this.removing--;
      this.schedule();
    }
  }

  private closing(item: Candidate): boolean {
    return item.phase === 'closing';
  }
}

export const processScopeBudget = new ScopeBudget();
