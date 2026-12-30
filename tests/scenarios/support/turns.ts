import type { KapTurn } from '@moonshot-ai/testkit/kap';

/**
 * The turns without how long each thought took. A running server counts a thought until the whole reply has ended,
 * a restarted one until the last word of the thought, so the two differ. Remove this once the server counts both alike,
 * and the same exception in packages/kap-server/test/sessions.test.ts.
 */
export function withoutThinkingTime(turns: readonly KapTurn[]): KapTurn[] {
  return turns.map((turn) => ({ ...turn, items: turn.items.map((item) => (item.type === 'reasoning' ? { ...item, duration_ms: undefined } : item)) }));
}
