import { constants, monitorEventLoopDelay, performance, PerformanceObserver } from 'node:perf_hooks';
import type { IntervalHistogram } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import type { IAppendLogStore, ILogService } from '@moonshot-ai/agent-core-v2';
import type { EngineMemory } from '@moonshot-ai/agent-core-v2/app/diagnostics/engineMemory';

const MINUTE = 60_000;
const GC_WINDOW = 32;
const LAG_TIMER_PERIOD_MS = 100;

interface SamplerOptions {
  readonly source: Pick<EngineMemory, 'snapshot' | 'dispose'>;
  readonly append: () => ReturnType<NonNullable<IAppendLogStore['memoryStats']>> | undefined;
  readonly log: Pick<ILogService, 'info'>;
  readonly memory?: () => NodeJS.MemoryUsage;
  readonly heapLimit?: () => number;
  readonly timerIntervals?: Pick<IntervalHistogram, 'enable' | 'disable' | 'percentile' | 'reset'>;
}

interface GcReading {
  heap_used_bytes: number;
  duration_ms: number;
}

function count(value: number): number {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export class EngineMemorySampler {
  private timer?: NodeJS.Timeout;
  private closed = false;
  private readonly timerIntervals: NonNullable<SamplerOptions['timerIntervals']>;
  private readonly gc = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if ('detail' in entry && entry.detail && typeof entry.detail === 'object' &&
        'kind' in entry.detail && entry.detail.kind === constants.NODE_PERFORMANCE_GC_MAJOR) {
        this.observeMajorGc(entry.duration);
      }
    }
  });
  private readonly recent: GcReading[] = [];
  private gcCount = 0;
  private ticks = 0;
  private lastFlushErrors = 0;
  private lastMaxFlushMs = 0;
  private readonly reportedSessions = new WeakMap<object, string>();
  private readonly memory: () => NodeJS.MemoryUsage;
  private readonly heapLimit: () => number;

  constructor(private readonly options: SamplerOptions) {
    this.memory = options.memory ?? process.memoryUsage;
    this.heapLimit = options.heapLimit ?? (() => getHeapStatistics().heap_size_limit);
    this.timerIntervals = options.timerIntervals ?? monitorEventLoopDelay({ resolution: LAG_TIMER_PERIOD_MS });
  }

  start(): void {
    if (this.timer || this.closed) return;
    this.timerIntervals.enable();
    this.gc.observe({ entryTypes: ['gc'] });
    this.tick(true);
    this.schedule();
  }

  private schedule(): void {
    if (this.closed) return;
    this.timer = setTimeout(() => {
      this.tick();
      this.schedule();
    }, this.ticks === 4 ? MINUTE - 1_000 : MINUTE);
    this.timer.unref();
  }

  observeMajorGc(durationMs: number): void {
    if (this.closed) return;
    try {
      const heap = this.memory().heapUsed;
      this.recent[this.gcCount % GC_WINDOW] = { heap_used_bytes: count(heap), duration_ms: count(Math.round(durationMs)) };
      this.gcCount++;
    } catch {
      return;
    }
  }

  private tick(initial = false): void {
    if (this.closed) return;
    let unavailable = 0;
    const read = <T>(get: () => T): T | undefined => {
      try {
        return get();
      } catch {
        unavailable++;
        return undefined;
      }
    };
    const usage = read(this.memory);
    const limit = read(this.heapLimit);
    const append = read(this.options.append);
    const pressure = usage && limit && usage.heapUsed >= limit * 0.75;
    const writePressure = append && (append.failedLogs > 0 || append.oldestFlushMs >= 30_000 ||
      append.flushErrors > this.lastFlushErrors || (append.maxFlushMs >= 30_000 && append.maxFlushMs > this.lastMaxFlushMs));
    if (!initial && ++this.ticks < 5 && !pressure && !writePressure) return;
    this.ticks = 0;
    if (append) {
      this.lastFlushErrors = append.flushErrors;
      this.lastMaxFlushMs = append.maxFlushMs;
    }
    const engine = read(() => this.options.source.snapshot());
    const last = this.recent[(this.gcCount - 1) % GC_WINDOW];
    const lag = read(() => Math.max(0, Math.round(this.timerIntervals.percentile(99) / 1e6 - LAG_TIMER_PERIOD_MS)));
    read(() => this.timerIntervals.reset());
    for (const session of engine?.details ?? []) {
      read(() => {
        const signature = `${session.scopes}:${session.wireRecords}:${session.wireBytes}`;
        if (this.reportedSessions.get(session.log) === signature) return;
        this.reportedSessions.set(session.log, signature);
        session.log.info('engine.memory.session', {
          schema_version: 1,
          ...(usage && { heap_used_bytes: count(usage.heapUsed) }),
          ...(limit !== undefined && { heap_limit_bytes: count(limit) }),
          scopes: count(session.scopes), subagent_scopes: count(session.subagentScopes),
          wire_records: count(session.wireRecords), wire_bytes: count(session.wireBytes),
          agents: session.agents.slice(0, 8).map(agent => ({
            agent_id: agent.agentId, state: agent.state,
            wire_records: count(agent.wireRecords), wire_bytes: count(agent.wireBytes),
          })),
        });
      });
    }
    read(() => this.options.log.info('engine.memory', {
      schema_version: 1,
      pid: process.pid,
      started_ms: Math.floor(performance.timeOrigin),
      uptime_ms: Math.floor(process.uptime() * 1000),
      ...(usage && {
        rss_bytes: count(usage.rss), heap_used_bytes: count(usage.heapUsed), heap_total_bytes: count(usage.heapTotal),
        external_bytes: count(usage.external), array_buffers_bytes: count(usage.arrayBuffers),
      }),
      ...(limit !== undefined && { heap_limit_bytes: count(limit) }),
      event_loop_p99_ms: lag,
      major_gc_count: this.gcCount,
      ...(last && { post_gc_observed: {
        ...last, retained: this.recent.length, min_heap_bytes: Math.min(...this.recent.map(item => item.heap_used_bytes)),
      } }),
      ...(engine && {
        sessions: count(engine.sessions), active_scopes: count(engine.activeScopes),
        retired_scopes: count(engine.retiredScopes), read_only_scopes: count(engine.readOnlyScopes),
        closing_scopes: count(engine.closingScopes), subagent_scopes: count(engine.subagentScopes),
        wire_records: count(engine.wireRecords), wire_bytes: count(engine.wireBytes),
        output_bodies: count(engine.outputBodies), output_handles: count(engine.outputHandles),
        output_writers: count(engine.outputWriters), output_readers: count(engine.outputReaders),
        output_queues: count(engine.outputQueues),
        largest: engine.largest.slice(0, 5).map(item => ({
          slot: count(item.slot), wire_records: count(item.wireRecords), wire_bytes: count(item.wireBytes),
          scopes: count(item.scopes),
        })),
      }),
      ...(append && {
        pending_records: count(append.pendingRecords), in_flight_bytes: count(append.inFlightBytes),
        retry_bytes: count(append.retryBytes), failed_logs: count(append.failedLogs), oldest_flush_ms: count(append.oldestFlushMs),
        flush_errors: count(append.flushErrors), max_flush_ms: count(append.maxFlushMs), max_in_flight_bytes: count(append.maxInFlightBytes),
      }),
      unavailable: unavailable + count(engine?.unavailable ?? 0),
    }));
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.gc.disconnect();
    this.timerIntervals.disable();
    this.recent.length = 0;
    this.options.source.dispose();
  }
}
