import type { KapTurn } from '#/kap/frames';

type Failure = [number, unknown, unknown, unknown];
type Span = [number, number, unknown, unknown];

interface Stamp {
  turns: number;
  errors: Failure[];
  spans: Span[];
}

function snapshot(turns: readonly KapTurn[], limit = turns.length): Stamp {
  const errors: Failure[] = [];
  const spans: Span[] = [];
  const count = Math.min(limit, turns.length);
  for (let index = 0; index < count; index++) {
    const turn = turns[index]!;
    if (turn['outcome'] === 'failed') {
      const error = turn['error'] as Record<string, unknown> | undefined;
      errors.push([index, turn['end_reason'], error?.['code'], error?.['status_code']]);
    }
    if (turn['outcome'] !== 'completed') continue;
    let block = 0;
    for (const item of turn.items) {
      if (item.type === 'reasoning') spans.push([index, block++, item['started_at'], item['duration_ms']]);
    }
  }
  return { turns: count, errors, spans };
}

function inspect(old: Stamp, cold: Stamp) {
  let changed = 0, missing = 0, zero = 0, max = 0, start = 0, paired = 0, positions = 0, second = 0;
  const examples: number[][] = [];
  for (const [i, [turn, block, at, ms]] of old.spans.entries()) {
    const current = cold.spans[i];
    if (!current || current[0] !== turn || current[1] !== block) {
      positions++;
      continue;
    }
    if (at !== current[2]) start++;
    const resumed = current[3];
    if (typeof ms !== 'number' || typeof resumed !== 'number') {
      if (ms !== resumed) changed++;
      missing++;
      continue;
    }
    paired++;
    if (ms === 0) zero++;
    if (ms === resumed) continue;
    changed++;
    max = Math.max(max, Math.abs(ms - resumed));
    if (Math.floor(ms / 1000) !== Math.floor(resumed / 1000)) second++;
    if (examples.length < 4) examples.push([turn, block, ms, resumed]);
  }
  const classification = JSON.stringify(old.errors) !== JSON.stringify(cold.errors);
  return {
    turns: old.turns, retained: cold.turns, errors: old.errors.length, classification,
    spans: old.spans.length, replayed: cold.spans.length, positions, start, paired, missing, zero, changed, second, max, examples,
  };
}

export class ReplayObservation {
  private readonly pending = new Map<string, { value: Stamp; us: number }>();
  private readonly reports: (ReturnType<typeof inspect> & { us: number; payload: Stamp })[] = [];

  capture(id: string, turns: readonly KapTurn[]): void {
    const t = performance.now();
    const value = snapshot(turns);
    this.pending.set(id, { value, us: (performance.now() - t) * 1000 });
  }

  compare(id: string, turns: readonly KapTurn[]): void {
    const prior = this.pending.get(id);
    if (!prior) return;
    const t = performance.now();
    const report = inspect(prior.value, snapshot(turns, prior.value.turns));
    this.reports.push({ ...report, us: Math.round(prior.us + (performance.now() - t) * 1000), payload: prior.value });
    this.pending.delete(id);
  }

  finish() {
    const results = this.reports.map(({ payload, ...r }) => ({ ...r, bytes: Buffer.byteLength(JSON.stringify(payload)) }));
    return { notRead: this.pending.size, results };
  }
}
