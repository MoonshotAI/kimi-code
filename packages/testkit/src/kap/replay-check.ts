import type { KapTurn } from '#/kap/frames';

function replayIdentity(turn: KapTurn): string {
  // A continuation after compaction can be rebuilt with a different turn_id and started_at.
  const number = turn['turn_number'];
  const prompts = turn['prompt_ids'] ?? turn.items.find(item => item.type === 'user_message' && item['placement'] === 'opener')?.['prompt_ids'];
  return JSON.stringify([turn['kind'], number ?? [turn.turn_id, turn['started_at']], prompts]);
}

function facts(turn: KapTurn) {
  const error = turn['error'] as Record<string, unknown> | undefined;
  const failure = turn['outcome'] === 'failed'
    ? JSON.stringify({ outcome: 'failed', reason: turn['end_reason'], code: error?.['code'], http: error?.['status_code'] })
    : undefined;
  const spans = turn['status'] === 'ended' && turn['outcome'] === 'completed'
    ? turn.items.filter(item => item.type === 'reasoning' && item['status'] === 'ended').map(item => ({
        id: item.item_id, step: item['step_index'], start: item['started_at'], ms: item['duration_ms'],
      }))
    : [];
  return { ordinal: turn.ordinal, failure, spans };
}

type Facts = ReturnType<typeof facts>;

export function replayFacts(turns: readonly KapTurn[]): Map<string, Facts[]> {
  const byTurn = new Map<string, Facts[]>();
  for (const turn of turns) {
    const key = replayIdentity(turn);
    const group = byTurn.get(key) ?? [];
    group.push(facts(turn));
    byTurn.set(key, group);
  }
  return byTurn;
}

function relevant(turn: Facts): boolean {
  return turn.failure !== undefined || turn.spans.length > 0;
}

function validDuration(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

function timingProblem(before: Facts['spans'], after: Facts['spans']): string | undefined {
  if (before.length !== after.length) return `expected ${before.length} reasoning items, got ${after.length}`;
  const saved = new Map(after.map(span => [span.id, span]));
  if (saved.size !== after.length || new Set(before.map(span => span.id)).size !== before.length) return 'duplicate reasoning item ID';
  for (const a of before) {
    const b = saved.get(a.id);
    if (!b || a.step !== b.step || typeof a.start !== 'string' || a.start !== b.start) return `cannot match reasoning item ${a.id}`;
    if (a.ms === undefined && b.ms === undefined) continue;
    const where = `reasoning item ${a.id} duration_ms`;
    if (!validDuration(a.ms)) return `${where} is invalid before restart`;
    if (!validDuration(b.ms)) return `${where} is invalid after restart`;
    if (a.ms !== b.ms) return `${where} changed from ${String(a.ms ?? 'missing')} to ${String(b.ms ?? 'missing')}`;
  }
}

export function replayProblem(before: ReturnType<typeof replayFacts>, after: readonly KapTurn[]): string | undefined {
  const saved = replayFacts(after);
  for (const [key, originals] of before) {
    const matches = saved.get(key) ?? [];
    if (!originals.some(relevant) && !matches.some(relevant)) continue;
    const first = originals[0]!;
    const where = `turn at ordinal ${first.ordinal}`;
    if (originals.length !== 1 || matches.length !== 1) return `cannot uniquely match ${where} (${originals.length} before, ${matches.length} after)`;
    const restored = matches[0]!;
    if (first.failure !== restored.failure) {
      return `${where} failure changed from ${first.failure ?? 'not failed'} to ${restored.failure ?? 'not failed'}`;
    }
    const problem = timingProblem(first.spans, restored.spans);
    if (problem) return `${where}: ${problem}`;
  }
}
