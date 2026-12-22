import { createControlledPromise } from '@antfu/utils';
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
  misses: number;
  retry?: ReturnType<typeof setTimeout>;
  phase: 'ready' | 'flush' | 'slow' | 'remove' | 'closing' | 'debt';
  blocker?: Blocker;
}

export class ScopeBudget {
  private readonly entries = new Set<Candidate>();
  private scheduled = false;
  private removing = 0;
  private stalledRemovals = 0;
  private readonly turns = new Map<Candidate, ReturnType<typeof createControlledPromise<void>>>();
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
      this.releaseTurn(item);
      clearTimeout(item.retry);
      entries.delete(id(item));
      this.entries.delete(item);
      this.schedule();
    };
    return {
      retire: (weight: Weight) => {
        if (disposed) return;
        const existing = find(weight);
        if (existing) {
          if (existing.phase === 'ready' && existing.misses) {
            clearTimeout(existing.retry);
            existing.retry = undefined;
            existing.misses = 0;
            this.schedule();
          }
          return;
        }
        const item: Candidate = { ...weight, owner, attempts: 0, misses: 0, phase: 'ready' };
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
        if (!item) return;
        item.phase = 'closing';
        this.releaseTurn(item);
        clearTimeout(item.retry);
        this.schedule();
      },
      didClose: forget,
      wake: () => this.schedule(),
      dispose: () => {
        disposed = true;
        for (const item of entries.values()) forget(item);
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
      if (item.phase === 'debt' || item.misses >= MAX_EVICT_ATTEMPTS) totals.debt++;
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
    return { ...totals, byState, stalledRemovals: this.stalledRemovals };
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

  private next(rechecking = false): Candidate | undefined {
    if (this.removing + this.turns.size >= 2) return;
    const sessions = new Map<ScopeOwner, { count: number; bytes: number }>();
    let total = 0;
    for (const item of this.entries) {
      if (item.phase === 'flush' && !rechecking) continue;
      if (item.phase === 'remove' || item.phase === 'closing') continue;
      if (!item.owner.capacity || (item.bytes !== undefined && item.bytes > SESSION_LIMIT)) continue;
      const usage = sessions.get(item.owner) ?? { count: 0, bytes: 0 };
      sessions.set(item.owner, usage);
      usage.count++;
      if (item.bytes !== undefined) {
        usage.bytes += item.bytes;
        total += item.bytes;
      }
    }
    let global: Candidate | undefined;
    for (const item of this.entries) {
      if (item.phase !== 'ready' || item.owner.flushing.has(id(item))) continue;
      const { owner, bytes, pending } = item;
      const usage = sessions.get(owner);
      const measure = pending || (bytes === undefined && !item.retry && item.misses < MAX_EVICT_ATTEMPTS);
      if (!owner.capacity && !measure) continue;
      const local =
        measure ||
        (bytes !== undefined && bytes > SESSION_LIMIT) ||
        (usage && (usage.count > owner.capacity || usage.bytes > SESSION_LIMIT));
      if (!local && (total <= PROCESS_LIMIT || global)) continue;
      item.blocker = owner.blocked(item);
      if (item.blocker) continue;
      if (local) return item;
      global = item;
    }
    return global;
  }

  private releaseTurn(item: Candidate): void {
    this.turns.get(item)?.resolve();
    this.turns.delete(item);
  }

  private async reclaim(item: Candidate): Promise<void> {
    const { owner, agentId, generation } = item;
    let operation: 'flush' | 'remove' = 'flush';
    let stalled = false;
    const monitor = () =>
      setTimeout(() => {
        if (operation === 'remove') {
          stalled = true;
          this.stalledRemovals++;
        }
        if (!this.entries.has(item)) return;
        owner.warn('subagent scope eviction timed out', { agentId, generation, operation });
        if (item.phase === 'flush') {
          item.phase = 'slow';
          this.releaseTurn(item);
          this.schedule();
        }
      }, owner.timeoutMs);
    const previous = this.turns.values().next().value;
    this.turns.set(item, createControlledPromise<void>());
    item.phase = 'flush';
    let timer = monitor();
    try {
      const key = id(item);
      owner.flushing.add(key);
      const bytes = await owner.flush(item).finally(() => {
        owner.flushing.delete(key);
      });
      clearTimeout(timer);
      if (previous && this.turns.values().next().value === previous) await previous;
      this.releaseTurn(item);
      if (!this.entries.has(item) || this.closing(item)) return;
      this.measured(item, bytes);
      item.phase = 'ready';
      if (this.next(true) !== item) return;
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
      this.releaseTurn(item);
      clearTimeout(timer);
      if (operation === 'remove') this.removing--;
      if (stalled) this.stalledRemovals--;
      this.schedule();
    }
  }

  private measured(item: Candidate, bytes: number | undefined): void {
    clearTimeout(item.retry);
    item.retry = undefined;
    item.bytes = bytes;
    item.pending = false;
    if (bytes !== undefined) {
      item.misses = 0;
      return;
    }
    if (++item.misses >= MAX_EVICT_ATTEMPTS) {
      item.owner.warn('Unknown subagent wire length', { agentId: item.agentId, generation: item.generation });
      return;
    }
    item.retry = setTimeout(() => {
      item.retry = undefined;
      this.schedule();
    }, 1000 * 2 ** (item.misses - 1));
    item.retry.unref();
  }

  private closing(item: Candidate): boolean {
    return item.phase === 'closing';
  }
}

export const processScopeBudget = new ScopeBudget();
