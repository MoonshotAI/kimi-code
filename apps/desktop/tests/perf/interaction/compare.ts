import { median } from '../../../../../tests/scenarios/support/perf-stats';

export type Side = 'reference' | 'candidate';
export interface Limit {
  readonly extraMs: number;
  readonly ratio: number;
}

export interface Pair {
  readonly reference: number;
  readonly candidate: number;
}

export const orders: readonly (readonly [Side, Side])[] = [
  ['reference', 'candidate'],
  ['candidate', 'reference'],
  ['candidate', 'reference'],
  ['reference', 'candidate'],
];

export function checkBudget(values: readonly number[], limit: number) {
  if (values.length !== orders.length) throw new Error(`Expected ${orders.length} measurements, received ${values.length}`);
  if (![limit, ...values].every(value => Number.isFinite(value) && value > 0)) throw new Error('Expected positive, finite durations');
  const over = values.filter(ms => ms >= limit).length;
  return { value: median(values), over, stalls: values.filter(ms => ms >= 1_000).length, exceeded: over >= 3 };
}

export function compare(pairs: readonly Pair[], limit: Limit) {
  if (pairs.length !== orders.length) throw new Error(`Incomplete comparison: expected ${orders.length} pairs, received ${pairs.length}`);
  const rows = pairs.map(({ reference, candidate }) => {
    if (![reference, candidate].every(x => Number.isFinite(x) && x > 0)) throw new Error('Both sides need a positive, finite duration');
    const delta = candidate - reference;
    const ratio = candidate / reference;
    return { delta, ratio, hit: delta >= limit.extraMs && ratio >= limit.ratio };
  });
  const hits = rows.filter(row => row.hit).length;
  return {
    reference: median(pairs.map(row => row.reference)),
    candidate: median(pairs.map(row => row.candidate)),
    delta: median(rows.map(row => row.delta)),
    ratio: median(rows.map(row => row.ratio)),
    hits,
    suspect: hits >= 3,
  };
}

/** Compares counts by their difference alone. Most versions have none, and nothing is a multiple of zero. */
export function compareCounts(pairs: readonly Pair[], extra: number) {
  if (pairs.length !== orders.length) throw new Error(`Incomplete comparison: expected ${orders.length} pairs, received ${pairs.length}`);
  const hits = pairs.filter(({ reference, candidate }) => candidate - reference >= extra).length;
  return { hits, suspect: hits >= 3 };
}

export interface Keystroke {
  readonly due: number;
  readonly sent: number;
  readonly done: number;
}

export function feedbackTimes(strokes: readonly Keystroke[], received: readonly number[], frames: readonly number[], uncertainty: number) {
  if (strokes.length === 0 || strokes.length !== received.length || received.length !== frames.length) {
    throw new Error('Incomplete key delivery or rendering');
  }
  if (!Number.isFinite(uncertainty) || uncertainty < 0 || uncertainty > 25) throw new Error('Unreliable browser clock alignment');
  let blockedUntil = 0;
  let blockedMs = 0;
  const keys = strokes.map(({ due, sent, done }, i) => {
    const event = received[i]!;
    const frame = frames[i]!;
    if (![due, sent, done, event, frame].every(Number.isFinite) || done < sent || event + uncertainty + 1 < sent ||
        frame < event || (i > 0 && (frame < frames[i - 1]! || sent < strokes[i - 1]!.sent))) {
      throw new Error(`Invalid timing for key ${i + 1}`);
    }
    blockedMs += Math.max(0, frame - Math.max(blockedUntil, sent + 100));
    blockedUntil = frame;
    return { sent, late: sent - due, roundTrip: done - sent, dispatch: event - sent, render: frame - event, feedback: frame - sent, scheduled: frame - due };
  });
  return {
    keys, blockedMs,
    worst: Math.max(...keys.map(k => k.feedback)),
    overdue: Math.max(...keys.map(k => k.scheduled)),
    stalls: keys.filter(k => k.feedback >= 1_000).length,
  };
}
