const ROUTABLE_EVALUATION_LIMIT = 256;

interface RoutableEntry {
  readonly sessionId: string;
  readonly evaluationId: string;
}

export class RoutableEvaluations {
  private readonly bySession = new Map<string, Set<string>>();
  private readonly order: RoutableEntry[] = [];
  private readonly limit: number;

  constructor(limit: number = ROUTABLE_EVALUATION_LIMIT) {
    this.limit = Math.max(1, limit);
  }

  record(sessionId: string, evaluationId: string): void {
    if (sessionId.length === 0 || evaluationId.length === 0) return;
    const known = this.bySession.get(sessionId);
    if (known?.has(evaluationId) === true) return;
    if (known === undefined) this.bySession.set(sessionId, new Set([evaluationId]));
    else known.add(evaluationId);
    this.order.push({ sessionId, evaluationId });
    while (this.order.length > this.limit) {
      const oldest = this.order.shift();
      if (oldest === undefined) break;
      this.forget(oldest.sessionId, oldest.evaluationId);
    }
  }

  canRoute(sessionId: string, evaluationId: string): boolean {
    return this.bySession.get(sessionId)?.has(evaluationId) === true;
  }

  private forget(sessionId: string, evaluationId: string): void {
    const known = this.bySession.get(sessionId);
    if (known === undefined) return;
    known.delete(evaluationId);
    if (known.size === 0) this.bySession.delete(sessionId);
  }
}
