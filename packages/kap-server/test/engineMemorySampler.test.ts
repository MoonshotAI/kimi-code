import { afterEach, expect, it, vi } from 'vitest';
import { EngineMemorySampler } from '../src/services/engineMemorySampler';

const privateText = 'private-task-body';

function fixture(timerIntervals?: ConstructorParameters<typeof EngineMemorySampler>[0]['timerIntervals']) {
  vi.useFakeTimers();
  const rows: Record<string, unknown>[] = [];
  const sessionRows: Record<string, unknown>[] = [];
  const session = {
    log: { info: (_message: string, row: unknown) => sessionRows.push(row as Record<string, unknown>) },
    scopes: 10, subagentScopes: 9, wireRecords: 8, wireBytes: 800,
    agents: Array.from({ length: 9 }, (_, i) => ({
      agentId: `agent-${i}`, state: 'retired' as const, wireRecords: 9 - i, wireBytes: 900 - i, extra: privateText,
    })),
    extra: privateText,
  };
  const memory = vi.fn(() => ({ rss: 12, heapTotal: 10, heapUsed: 4, external: 3, arrayBuffers: 2, extra: privateText }));
  const snapshot = vi.fn(() => ({
    sessions: 1, activeScopes: 1, retiredScopes: 0, readOnlyScopes: 0, closingScopes: 0, subagentScopes: 9,
    wireRecords: 8, wireBytes: 800, outputBodies: 2, outputHandles: 2, outputWriters: 1, outputReaders: 3, outputQueues: 0, unavailable: 0,
    largest: Array.from({ length: 6 }, (_, i) => ({ slot: i, wireRecords: 8 - i, wireBytes: 800 - i, scopes: 1, extra: privateText })),
    details: [session],
    extra: privateText,
  }));
  const dispose = vi.fn();
  const stats = { pendingRecords: 1, inFlightBytes: 10, retryBytes: 0, failedLogs: 0, oldestFlushMs: 0,
    flushErrors: 0, maxFlushMs: 2, maxInFlightBytes: 12, extra: privateText };
  const sampler = new EngineMemorySampler({
    source: { snapshot, dispose },
    append: () => stats,
    log: { info: (_message, row) => rows.push(row as Record<string, unknown>) },
    memory, heapLimit: () => 10, timerIntervals,
  });
  return { sampler, rows, sessionRows, session, memory, snapshot, dispose, stats };
}

afterEach(() => vi.useRealTimers());

it('logs bounded numeric samples across intervals and releases the source and timer once', () => {
  const { sampler, rows, dispose } = fixture();
  const timers = vi.getTimerCount();
  sampler.start();
  sampler.start();
  vi.advanceTimersByTime(600_000);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toEqual({
    schema_version: 1, pid: process.pid, started_ms: expect.any(Number), uptime_ms: expect.any(Number),
    rss_bytes: 12, heap_used_bytes: 4, heap_total_bytes: 10, heap_limit_bytes: 10,
    external_bytes: 3, array_buffers_bytes: 2, event_loop_p99_ms: expect.any(Number),
    major_gc_count: 0, sessions: 1, active_scopes: 1, retired_scopes: 0, read_only_scopes: 0,
    closing_scopes: 0, subagent_scopes: 9, wire_records: 8, wire_bytes: 800, output_bodies: 2, output_handles: 2, output_writers: 1, output_readers: 3, output_queues: 0,
    pending_records: 1, in_flight_bytes: 10, retry_bytes: 0, failed_logs: 0, oldest_flush_ms: 0,
    flush_errors: 0, max_flush_ms: 2, max_in_flight_bytes: 12,
    unavailable: 0,
    largest: Array.from({ length: 5 }, (_, i) => ({ slot: i, wire_records: 8 - i, wire_bytes: 800 - i, scopes: 1 })),
  });
  expect(Buffer.byteLength(JSON.stringify(rows[0]))).toBeLessThanOrEqual(8192);
  sampler.dispose();
  sampler.dispose();
  vi.advanceTimersByTime(600_000);
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(timers);
  expect(rows).toHaveLength(3);
});

it('writes the largest agents of a session to its own log, and again only after the session changes', () => {
  const { sampler, rows, sessionRows, session } = fixture();
  try {
    sampler.start();
    expect(sessionRows).toEqual([{
      schema_version: 1, heap_used_bytes: 4, heap_limit_bytes: 10,
      scopes: 10, subagent_scopes: 9, wire_records: 8, wire_bytes: 800,
      agents: Array.from({ length: 8 }, (_, i) => ({
        agent_id: `agent-${i}`, state: 'retired', wire_records: 9 - i, wire_bytes: 900 - i,
      })),
    }]);
    expect(JSON.stringify(rows)).not.toContain('agent-0');
    vi.advanceTimersByTime(299_000);
    expect(rows).toHaveLength(2);
    expect(sessionRows).toHaveLength(1);
    session.wireBytes = 1_600;
    vi.advanceTimersByTime(300_000);
    expect(sessionRows).toHaveLength(2);
    expect(sessionRows[1]).toMatchObject({ wire_bytes: 1_600 });
  } finally {
    sampler.dispose();
  }
});

it('keeps the process sample when a session log refuses its line', () => {
  const { sampler, rows, session } = fixture();
  session.log.info = () => { throw new Error(privateText); };
  try {
    sampler.start();
    expect(rows[0]).toMatchObject({ unavailable: 1, wire_bytes: 800 });
  } finally {
    sampler.dispose();
  }
});

it('leaves time for timer drift before the five minute deadline', () => {
  const { sampler, rows } = fixture();
  try {
    sampler.start();
    vi.advanceTimersByTime(299_000);
    expect(rows).toHaveLength(2);
    vi.advanceTimersByTime(60_000);
    expect(rows).toHaveLength(2);
  } finally {
    sampler.dispose();
  }
});

it('keeps the latest major GC observations bounded and rate limits heap pressure samples', () => {
  const { sampler, rows, memory } = fixture();
  try {
    sampler.start();
    memory.mockImplementation(() => ({ rss: 15, heapTotal: 10, heapUsed: 9, external: 2, arrayBuffers: 1, extra: privateText }));
    for (let i = 1; i <= 80; i++) sampler.observeMajorGc(i);
    vi.advanceTimersByTime(59_999);
    expect(rows).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(rows).toHaveLength(2);
    expect(rows.at(-1)).toMatchObject({ major_gc_count: 80, post_gc_observed: { heap_used_bytes: 9, duration_ms: 80, retained: 32 } });
    vi.advanceTimersByTime(60_000);
    expect(rows).toHaveLength(3);
  } finally {
    sampler.dispose();
  }
});

it('reports only the delay beyond the 100 ms timer period as event loop lag', () => {
  const timerIntervals = { enable: vi.fn(() => true), disable: vi.fn(() => true), reset: vi.fn(), percentile: vi.fn(() => 0) };
  const { sampler, rows } = fixture(timerIntervals);
  try {
    timerIntervals.percentile.mockReturnValue(101_122_047);
    sampler.start();
    timerIntervals.percentile.mockReturnValue(493_000_000);
    vi.advanceTimersByTime(299_000);
    timerIntervals.percentile.mockReturnValue(99_600_000);
    vi.advanceTimersByTime(300_000);
    expect(rows.map(row => row['event_loop_p99_ms'])).toEqual([1, 393, 0]);
    expect(timerIntervals.percentile).toHaveBeenCalledWith(99);
    expect(timerIntervals.reset).toHaveBeenCalledTimes(3);
  } finally {
    sampler.dispose();
  }
});

it('retains evidence of a slow failed flush that recovered between ticks', () => {
  const { sampler, stats, rows } = fixture();
  try {
    sampler.start();
    Object.assign(stats, { pendingRecords: 0, inFlightBytes: 0, flushErrors: 1, maxFlushMs: 45_000 });
    vi.advanceTimersByTime(60_000);
    expect(rows.at(-1)).toMatchObject({ pending_records: 0, in_flight_bytes: 0, flush_errors: 1, max_flush_ms: 45_000 });
    vi.advanceTimersByTime(240_000);
    expect(rows).toHaveLength(2);
  } finally {
    sampler.dispose();
  }
});

it('keeps collecting other fields after a failed source and recovers on the next interval', () => {
  const { sampler, snapshot, rows } = fixture();
  snapshot.mockImplementationOnce(() => { throw new Error(privateText); });
  try {
    sampler.start();
    expect(rows[0]).toMatchObject({ unavailable: 1, heap_used_bytes: 4, pending_records: 1 });
    expect(Object.values(rows[0]!).every(value => typeof value === 'number')).toBe(true);
    vi.advanceTimersByTime(300_000);
    expect(rows.at(-1)).toMatchObject({ unavailable: 0, wire_records: 8 });
  } finally {
    sampler.dispose();
  }
});
