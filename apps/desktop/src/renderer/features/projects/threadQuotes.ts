import { reactive } from 'vue';

export interface ThreadQuote {
  readonly quote: string;
  readonly comment?: string;
  readonly source?: string;
}

const pending = reactive(new Map<string, ThreadQuote[]>());

function keyOf(sessionId: string, threadId: string): string {
  return JSON.stringify([sessionId, threadId]);
}

export function queueThreadQuote(sessionId: string, threadId: string, quote: ThreadQuote): void {
  const key = keyOf(sessionId, threadId);
  pending.set(key, [...(pending.get(key) ?? []), quote]);
}

export function hasThreadQuotes(sessionId: string, threadId: string): boolean {
  return (pending.get(keyOf(sessionId, threadId))?.length ?? 0) > 0;
}

export function takeThreadQuotes(sessionId: string, threadId: string): ThreadQuote[] {
  const key = keyOf(sessionId, threadId);
  const quotes = pending.get(key) ?? [];
  pending.delete(key);
  return quotes;
}
