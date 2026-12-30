import { monitorEventLoopDelay } from 'node:perf_hooks';

const NS_PER_MS = 1_000_000;

export interface EventLoopDelay {
  readonly p99Ms: number;
  readonly maxMs: number;
}

export interface EventLoopDelayMonitor {
  take(): EventLoopDelay | undefined;
  dispose(): void;
}

export function monitorEventLoop(resolutionMs = 20): EventLoopDelayMonitor {
  const histogram = monitorEventLoopDelay({ resolution: resolutionMs });
  histogram.enable();
  return {
    take: () => {
      if (histogram.count === 0) return undefined;
      const delay = {
        p99Ms: Math.round(histogram.percentile(99) / NS_PER_MS),
        maxMs: Math.round(histogram.max / NS_PER_MS),
      };
      histogram.reset();
      return delay;
    },
    dispose: () => histogram.disable(),
  };
}
