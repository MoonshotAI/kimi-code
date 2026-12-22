const MAX_EVICT_ATTEMPTS = 3;

export type EvictOutcome = 'removed' | 'missing' | 'closing' | 'deferred' | 'timeout' | 'failed';

export interface RetiredScope {
  readonly sessionId: string;
  readonly agentId: string;
  readonly generation: number | undefined;
  readonly retiredAt: number;
  readonly attempts: number;
}

interface ScopeState {
  readonly retired?: RetiredScope;
  readonly closing?: number;
}

type ScopeEvent =
  | { type: 'retire'; generation: number | undefined }
  | { type: 'revive' | 'created' | 'didClose' }
  | { type: 'willClose'; generation: number };

function transition(
  state: ScopeState,
  event: ScopeEvent,
  sessionId: string,
  agentId: string,
  retiredAt: number,
): ScopeState {
  switch (event.type) {
    case 'retire':
      return {
        ...state,
        retired: { sessionId, agentId, generation: event.generation ?? state.closing, retiredAt, attempts: 0 },
      };
    case 'revive':
      return { closing: state.closing };
    case 'willClose':
      return { ...state, closing: event.generation };
    case 'created':
    case 'didClose':
      return {};
  }
}

export class RetiredScopes {
  private readonly retired = new Map<string, RetiredScope>();
  private readonly closing = new Map<string, number>();
  private sequence = 0;

  constructor(private readonly sessionId: string) {}

  update(agentId: string, event: ScopeEvent): void {
    const retired = this.retired.get(agentId);
    const closing = this.closing.get(agentId);
    const next = transition({ retired, closing }, event, this.sessionId, agentId, ++this.sequence);
    if (next.retired !== retired) {
      this.retired.delete(agentId);
      if (next.retired) this.retired.set(agentId, next.retired);
    }
    if (next.closing === undefined) this.closing.delete(agentId);
    else this.closing.set(agentId, next.closing);
  }

  unavailable(agentId: string): 'closing' | 'missing' {
    return this.closing.has(agentId) ? 'closing' : 'missing';
  }

  current(scope: RetiredScope): boolean {
    return this.retired.get(scope.agentId) === scope;
  }

  takeOverflow(capacity: number, skipped: ReadonlySet<string>, keep = false): RetiredScope | undefined {
    if (this.retired.size <= capacity) return undefined;
    for (const scope of this.retired.values()) {
      if (scope.attempts >= MAX_EVICT_ATTEMPTS || skipped.has(scope.agentId)) continue;
      if (!keep) this.retired.delete(scope.agentId);
      return scope;
    }
    return undefined;
  }

  requeue(scope: RetiredScope, outcome: Exclude<EvictOutcome, 'removed' | 'missing'>): number | undefined {
    const next = outcome === 'timeout' ? { ...scope, attempts: scope.attempts + 1 } : scope;
    if (!this.retired.has(scope.agentId)) this.retired.set(scope.agentId, next);
    return next.attempts >= MAX_EVICT_ATTEMPTS ? next.attempts : undefined;
  }
}
