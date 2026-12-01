const NOTIFIED_TICKET_LIMIT = 256;

interface NotifiedEntry {
  readonly sessionId: string;
  readonly ticketId: string;
}

export class NotifiedTickets {
  private readonly bySession = new Map<string, Map<string, boolean>>();
  private readonly order: NotifiedEntry[] = [];
  private readonly limit: number;

  constructor(limit: number = NOTIFIED_TICKET_LIMIT) {
    this.limit = Math.max(1, limit);
  }

  record(sessionId: string, ticketId: string, authorized: boolean): void {
    if (sessionId.length === 0 || ticketId.length === 0) return;
    const known = this.bySession.get(sessionId) ?? new Map<string, boolean>();
    this.bySession.set(sessionId, known);
    if (!known.has(ticketId)) this.order.push({ sessionId, ticketId });
    known.set(ticketId, authorized);
    while (this.order.length > this.limit) {
      const oldest = this.order.shift();
      if (oldest === undefined) break;
      this.forget(oldest.sessionId, oldest.ticketId);
    }
  }

  authorityOf(sessionId: string, ticketId: string): boolean | undefined {
    return this.bySession.get(sessionId)?.get(ticketId);
  }

  private forget(sessionId: string, ticketId: string): void {
    const known = this.bySession.get(sessionId);
    if (known === undefined) return;
    known.delete(ticketId);
    if (known.size === 0) this.bySession.delete(sessionId);
  }
}
