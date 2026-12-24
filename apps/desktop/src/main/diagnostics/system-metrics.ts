
import { cpus, freemem, loadavg, totalmem } from 'node:os';

import { app, BrowserWindow } from 'electron';
import type { ProcessMetric } from 'electron';

import { log } from './log';
import type { SystemMetricsEvent } from './telemetry-events';
import { trackDesktopEvent } from './track';
import { descendantsOf, readUnixProcessMemory, type ProcessMemoryEntry } from '../terminal/processes';
import { getMainWindow } from '../window/window-registry';
import { monitorEventLoop, type EventLoopDelay, type EventLoopDelayMonitor } from '../../engine/event-loop';
import { ENGINE_SERVICE_NAME, type EngineProcessMode } from '../server/engine-mode';

const INTERVAL_MS = 300_000;
const WARMUP_SAMPLE_MS = 1_500;
const JS_HEAP_READ_TIMEOUT_MS = 2_000;

const JS_HEAP_EXPRESSION =
  'performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize, limit: performance.memory.jsHeapSizeLimit } : null';

export interface ChromiumProcessMetrics {
  renderer_process_count: number;
  renderer_working_set_bytes?: number;
  gpu_working_set_bytes?: number;
  engine_working_set_bytes?: number;
  other_working_set_bytes?: number;
  renderer_cpu_seconds?: number;
  gpu_cpu_seconds?: number;
  other_cpu_seconds?: number;
}

type RuntimeProcessMetric = Omit<ProcessMetric, 'memory'> & {
  readonly memory?: ProcessMetric['memory'];
};

interface ProcessMetricGroup {
  count: number;
  workingSetBytes: number;
  memoryComplete: boolean;
  cpuSeconds?: number;
}

function createProcessMetricGroup(): ProcessMetricGroup {
  return { count: 0, workingSetBytes: 0, memoryComplete: true };
}

function addProcessMetric(group: ProcessMetricGroup, metric: RuntimeProcessMetric): void {
  group.count += 1;
  const workingSetKb = metric.memory?.workingSetSize;
  if (typeof workingSetKb === 'number' && Number.isFinite(workingSetKb) && workingSetKb >= 0) {
    group.workingSetBytes += workingSetKb * 1024;
  } else {
    group.memoryComplete = false;
  }
  const cpuSeconds = metric.cpu.cumulativeCPUUsage;
  if (typeof cpuSeconds === 'number' && Number.isFinite(cpuSeconds) && cpuSeconds >= 0) {
    group.cpuSeconds = (group.cpuSeconds ?? 0) + cpuSeconds;
  }
}

export function aggregateProcessMetrics(
  metrics: readonly RuntimeProcessMetric[],
): ChromiumProcessMetrics {
  const renderer = createProcessMetricGroup();
  const gpu = createProcessMetricGroup();
  const engine = createProcessMetricGroup();
  const other = createProcessMetricGroup();
  for (const metric of metrics) {
    if (metric.type === 'Browser') {
      continue;
    } else if (metric.type === 'Tab') {
      addProcessMetric(renderer, metric);
    } else if (metric.type === 'GPU') {
      addProcessMetric(gpu, metric);
    } else if (metric.type === 'Utility' && metric.name === ENGINE_SERVICE_NAME) {
      addProcessMetric(engine, metric);
    } else {
      addProcessMetric(other, metric);
    }
  }
  const result: ChromiumProcessMetrics = {
    renderer_process_count: renderer.count,
  };
  if (renderer.count === 0 || renderer.memoryComplete) {
    result.renderer_working_set_bytes = renderer.workingSetBytes;
  }
  if (gpu.count === 0 || gpu.memoryComplete) {
    result.gpu_working_set_bytes = gpu.workingSetBytes;
  }
  if (engine.count > 0 && engine.memoryComplete) {
    result.engine_working_set_bytes = engine.workingSetBytes;
  }
  if (other.count === 0 || other.memoryComplete) {
    result.other_working_set_bytes = other.workingSetBytes;
  }
  if (renderer.cpuSeconds !== undefined) result.renderer_cpu_seconds = renderer.cpuSeconds;
  if (gpu.cpuSeconds !== undefined) result.gpu_cpu_seconds = gpu.cpuSeconds;
  if (other.cpuSeconds !== undefined) result.other_cpu_seconds = other.cpuSeconds;
  return result;
}

export interface DescendantProcessMetrics {
  descendant_process_count: number;
  descendant_rss_bytes: number;
}

export async function readDescendantProcesses(platform: NodeJS.Platform = process.platform): Promise<ProcessMemoryEntry[]> {
  if (platform === 'win32') throw new Error('unsupported on win32');
  const chromiumBefore = app.getAppMetrics();
  const entries = await readUnixProcessMemory();
  const chromiumPids = new Set([...chromiumBefore, ...app.getAppMetrics()].map((metric) => metric.pid));
  return descendantsOf(entries, process.pid).filter((entry) => !chromiumPids.has(entry.pid));
}

export function summarizeDescendantProcesses(entries: readonly ProcessMemoryEntry[]): DescendantProcessMetrics {
  return {
    descendant_process_count: entries.length,
    descendant_rss_bytes: entries.reduce((total, entry) => total + entry.rssBytes, 0),
  };
}

async function readDescendantProcessMetrics(): Promise<DescendantProcessMetrics | undefined> {
  try {
    return summarizeDescendantProcesses(await readDescendantProcesses());
  } catch {
    return undefined;
  }
}

let intervalTimer: ReturnType<typeof setInterval> | null = null;
let warmupTimer: ReturnType<typeof setTimeout> | null = null;
let previousCpuUsage: NodeJS.CpuUsage | null = null;
let previousHrtime: bigint | null = null;
let processStartedAtSeconds = 0;
let sampleInFlight = false;
let sessionCountProvider: (() => Promise<number>) | null = null;
let engineProcess: EngineProcessMode | undefined;
let engineEventLoopDelayProvider: (() => Promise<EventLoopDelay | undefined>) | null = null;
let mainEventLoop: EventLoopDelayMonitor | null = null;

export interface DesktopSystemMetricsOptions {
  sessionCount?: () => Promise<number>;
  engineProcess?: EngineProcessMode;
  engineEventLoopDelay?: () => Promise<EventLoopDelay | undefined>;
  mainEventLoop?: EventLoopDelayMonitor;
}

export function startDesktopSystemMetrics(options: DesktopSystemMetricsOptions = {}): void {
  if (intervalTimer !== null) return;
  sessionCountProvider = options.sessionCount ?? null;
  engineProcess = options.engineProcess;
  engineEventLoopDelayProvider = options.engineEventLoopDelay ?? null;
  mainEventLoop = options.mainEventLoop ?? monitorEventLoop();
  previousCpuUsage = process.cpuUsage();
  previousHrtime = process.hrtime.bigint();
  processStartedAtSeconds = Math.floor(Date.now() / 1000 - process.uptime());
  warmupTimer = setTimeout(() => {
    warmupTimer = null;
    void sampleSafely();
  }, WARMUP_SAMPLE_MS);
  warmupTimer.unref?.();
  intervalTimer = setInterval(() => {
    void sampleSafely();
  }, INTERVAL_MS);
  intervalTimer.unref?.();
}

export function stopDesktopSystemMetrics(): void {
  if (warmupTimer !== null) {
    clearTimeout(warmupTimer);
    warmupTimer = null;
  }
  if (intervalTimer !== null) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
  sessionCountProvider = null;
  engineProcess = undefined;
  engineEventLoopDelayProvider = null;
  mainEventLoop?.dispose();
  mainEventLoop = null;
}

async function sampleSafely(): Promise<void> {
  if (sampleInFlight) return;
  sampleInFlight = true;
  try {
    await sample();
  } catch (error) {
    log.error(
      `[kimi-desktop] system metrics sampling failed; will retry: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    sampleInFlight = false;
  }
}

async function sample(): Promise<void> {
  const now = process.hrtime.bigint();
  const elapsedUs = previousHrtime === null ? 0 : Number(now - previousHrtime) / 1_000;
  const cpu =
    previousCpuUsage === null ? { user: 0, system: 0 } : process.cpuUsage(previousCpuUsage);
  previousCpuUsage = process.cpuUsage();
  previousHrtime = now;

  const mem = process.memoryUsage();
  const properties: SystemMetricsEvent = {
    process_started_at: processStartedAtSeconds,
    process_uptime_ms: Math.round(process.uptime() * 1000),
    rss_bytes: mem.rss,
    heap_used_bytes: mem.heapUsed,
    heap_total_bytes: mem.heapTotal,
    external_bytes: mem.external,
    array_buffers_bytes: mem.arrayBuffers,
    cpu_user_us: cpu.user,
    cpu_system_us: cpu.system,
    cpu_elapsed_us: Math.round(elapsedUs),
    load_avg_1m: loadavg()[0] ?? 0,
    free_mem_bytes: freemem(),
    total_mem_bytes: totalmem(),
    cpu_count: cpus().length,
    window_count: BrowserWindow.getAllWindows().length + (getMainWindow()?.isDestroyed() === false ? 1 : 0),
    ...aggregateProcessMetrics(app.getAppMetrics()),
  };
  const constrainedMemory = getConstrainedMemoryBytes();
  if (constrainedMemory !== undefined) properties.constrained_memory_bytes = constrainedMemory;
  if (engineProcess !== undefined) properties.engine_process = engineProcess;
  const mainDelay = mainEventLoop?.take();
  if (mainDelay !== undefined) {
    properties.main_event_loop_delay_p99_ms = mainDelay.p99Ms;
    properties.main_event_loop_delay_max_ms = mainDelay.maxMs;
  }
  const engineDelay = await readEngineEventLoopDelay();
  if (engineDelay !== undefined) {
    properties.engine_event_loop_delay_p99_ms = engineDelay.p99Ms;
    properties.engine_event_loop_delay_max_ms = engineDelay.maxMs;
  }

  const descendants = await readDescendantProcessMetrics();
  if (descendants !== undefined) Object.assign(properties, descendants);

  const sessionCount = await readSessionCount();
  if (sessionCount !== undefined) properties.session_count = sessionCount;

  const jsHeap = await readRendererJsHeap();
  if (jsHeap !== null) {
    properties.renderer_js_heap_used_bytes = jsHeap.used;
    properties.renderer_js_heap_total_bytes = jsHeap.total;
    properties.renderer_js_heap_limit_bytes = jsHeap.limit;
  }
  trackDesktopEvent('system_metrics', properties);
}

export interface RendererJsHeap {
  used: number;
  total: number;
  limit: number;
}

async function readEngineEventLoopDelay(): Promise<EventLoopDelay | undefined> {
  if (engineEventLoopDelayProvider === null) return undefined;
  try {
    return await engineEventLoopDelayProvider();
  } catch {
    return undefined;
  }
}

async function readSessionCount(): Promise<number | undefined> {
  if (sessionCountProvider === null) return undefined;
  try {
    const value = await sessionCountProvider();
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

export async function readRendererJsHeap(): Promise<RendererJsHeap | null> {
  const win = getMainWindow();
  if (win === null || win.isDestroyed()) return null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const result: unknown = await Promise.race([
      win.webContents.executeJavaScript(JS_HEAP_EXPRESSION),
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), JS_HEAP_READ_TIMEOUT_MS);
        timeout.unref?.();
      }),
    ]);
    return asRendererJsHeap(result);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function asRendererJsHeap(value: unknown): RendererJsHeap | null {
  if (typeof value !== 'object' || value === null) return null;
  const { used, total, limit } = value as Record<string, unknown>;
  if (
    typeof used !== 'number' ||
    !Number.isFinite(used) ||
    used < 0 ||
    typeof total !== 'number' ||
    !Number.isFinite(total) ||
    total < 0 ||
    typeof limit !== 'number' ||
    !Number.isFinite(limit) ||
    limit < 0
  ) {
    return null;
  }
  return { used, total, limit };
}

function getConstrainedMemoryBytes(): number | undefined {
  if (typeof process.constrainedMemory !== 'function') return undefined;
  const value = process.constrainedMemory();
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
