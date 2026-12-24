import type { IDisposable, TelemetryProperties } from '@moonshot-ai/agent-core-v2';
import { Emitter, type Event } from '@moonshot-ai/agent-core-v2/_base/event';

import type { EngineHost } from '../../engine/engine-host';
import type { EventLoopDelay } from '../../engine/event-loop';
import type { EngineLog } from '../../engine/host';
import type { EngineAddress } from '../../engine/host-bridge';
import type { EngineTelemetry, EngineTelemetryOptions, EngineTrack } from '../../engine/telemetry';
import type { EngineProcessExitEvent } from '../diagnostics/telemetry-events';
import type { UtilityEngine, UtilityEngineExit } from './engine-process';

export const ENGINE_MAX_RESTARTS = 5;
export const ENGINE_STABLE_UPTIME_MS = 10 * 60_000;
const ENGINE_MEMORY_SAMPLE_MS = 60_000;
const MAX_PENDING_EVENTS = 200;

export interface EngineStartRequest {
  readonly port: number;
  readonly keptBrowserSessions: readonly string[];
}

export interface EngineSupervisorDeps {
  readonly start: (request: EngineStartRequest) => Promise<UtilityEngine>;
  readonly port: number;
  readonly keptBrowserSessions: () => readonly string[];
  readonly reportExit: (event: EngineProcessExitEvent) => void;
  readonly workingSetBytes: (pid: number) => number | undefined;
  readonly log: EngineLog;
  readonly now?: () => number;
}

export interface SupervisedEngine extends EngineHost {
  readonly onDidRestart: Event<EngineAddress>;
  readonly onDidFail: Event<Error>;
  eventLoopDelay(): Promise<EventLoopDelay | undefined>;
}

export async function startSupervisedEngine(deps: EngineSupervisorDeps): Promise<SupervisedEngine> {
  const now = deps.now ?? Date.now;
  const restarted = new Emitter<EngineAddress>();
  const failed = new Emitter<Error>();
  const trackedChanged = new Emitter<void>();
  let current = await deps.start({ port: deps.port, keptBrowserSessions: deps.keptBrowserSessions() });
  let startedAt = now();
  let restarts = 0;
  let stopped = false;
  let exited = false;
  let cleanup = Promise.resolve();
  let workingSet: number | undefined;
  let watching: IDisposable[] = [];
  let telemetryOptions: EngineTelemetryOptions | undefined;
  let telemetry: EngineTelemetry | null = null;
  let track: EngineTrack | undefined;
  const pending: [string, TelemetryProperties | undefined][] = [];

  const sampler = setInterval(() => {
    if (current.pid !== undefined) workingSet = deps.workingSetBytes(current.pid) ?? workingSet;
  }, ENGINE_MEMORY_SAMPLE_MS);
  sampler.unref();

  const sendOrQueue: EngineTrack = (event, properties) => {
    if (track !== undefined) {
      track(event, properties);
      return;
    }
    if (pending.length >= MAX_PENDING_EVENTS) pending.shift();
    pending.push([event, properties]);
  };
  const acceptTrack = (next: EngineTrack): void => {
    track = next;
    for (const [event, properties] of pending.splice(0)) next(event, properties);
  };

  const recover = async (exit: UtilityEngineExit): Promise<void> => {
    exited = true;
    telemetry = null;
    track = undefined;
    cleanup = current.killTrackedProcesses();
    const uptime = now() - startedAt;
    if (uptime >= ENGINE_STABLE_UPTIME_MS) restarts = 0;
    const willRestart = restarts < ENGINE_MAX_RESTARTS;
    deps.log.error(`[kimi-desktop] engine process exited unexpectedly: reason=${exit.reason} code=${exit.code} uptime=${uptime}ms; ${willRestart ? `restarting (${restarts + 1}/${ENGINE_MAX_RESTARTS})` : `giving up after ${restarts} restarts`}`);
    const exitEvent: EngineProcessExitEvent = {
      reason: exit.reason,
      exit_code: exit.code,
      uptime_ms: uptime,
      restart_count: restarts,
      will_restart: willRestart,
      ...(workingSet === undefined ? {} : { working_set_bytes: workingSet }),
    };
    deps.reportExit(exitEvent);
    if (!willRestart) {
      failed.fire(new Error(`The Kimi Code engine stopped unexpectedly ${restarts + 1} times in a row (last reason: ${exit.reason}).`));
      return;
    }
    restarts += 1;
    const kept = deps.keptBrowserSessions();
    let next: UtilityEngine;
    try {
      next = await deps.start({ port: current.port, keptBrowserSessions: kept }).catch((error: unknown) => {
        deps.log.warn(`[kimi-desktop] engine could not reuse port ${current.port}, starting on a new port: ${error instanceof Error ? error.message : String(error)}`);
        return deps.start({ port: 0, keptBrowserSessions: kept });
      });
    } catch (error) {
      deps.log.error(`[kimi-desktop] engine could not be started again: ${error instanceof Error ? error.message : String(error)}`);
      deps.reportExit({ ...exitEvent, will_restart: false });
      failed.fire(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (stopped) {
      await next.close().catch(() => {});
      return;
    }
    current = next;
    exited = false;
    startedAt = now();
    workingSet = undefined;
    watch(next);
    trackedChanged.fire();
    if (telemetryOptions !== undefined) {
      telemetry = await next.wireTelemetry({ ...telemetryOptions, firstLaunch: false, onTrackReady: acceptTrack }).catch(() => null);
    }
    restarted.fire({ host: next.host, port: next.port, deviceId: next.deviceId });
  };

  const watch = (engine: UtilityEngine): void => {
    for (const disposable of watching) disposable.dispose();
    watching = [
      engine.onDidChangeTrackedProcesses(() => trackedChanged.fire()),
      engine.onDidExit((exit) => {
        if (exit.expected || stopped || engine !== current) return;
        void recover(exit);
      }),
    ];
  };
  watch(current);

  const stop = (): void => {
    stopped = true;
    clearInterval(sampler);
    for (const disposable of watching) disposable.dispose();
    watching = [];
  };

  return {
    get host() {
      return current.host;
    },
    get port() {
      return current.port;
    },
    get deviceId() {
      return current.deviceId;
    },
    onDidRestart: restarted.event,
    onDidFail: failed.event,
    recoverHosts: () => current.recoverHosts(),
    imageMaxEdgePx: () => current.imageMaxEdgePx(),
    sessionCount: () => current.sessionCount(),
    eventLoopDelay: () => current.eventLoopDelay(),
    wireTelemetry: async (options) => {
      telemetryOptions = options;
      telemetry = await current.wireTelemetry({ ...options, onTrackReady: acceptTrack });
      if (telemetry === null) {
        telemetryOptions = undefined;
        return null;
      }
      options.onTrackReady(sendOrQueue);
      return { shutdown: () => telemetry?.shutdown() ?? Promise.resolve() };
    },
    trackedProcesses: () => current.trackedProcesses(),
    onDidChangeTrackedProcesses: (listener) => trackedChanged.event(listener),
    killTrackedProcessesSync: () => {
      stop();
      current.killTrackedProcessesSync();
    },
    close: async () => {
      stop();
      await Promise.all([cleanup, exited ? undefined : current.close()]);
    },
  };
}
