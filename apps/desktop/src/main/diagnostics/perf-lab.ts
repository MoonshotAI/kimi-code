import childProcess from 'node:child_process';
import { subscribe } from 'node:diagnostics_channel';
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { join } from 'node:path';

import { app } from 'electron';

const SAMPLING_INTERVAL_US = 200;
const PROFILE_MS = 8_000;
const TRACE_MS = 5_000;
const QUIT_POLL_MS = 50;
const QUIT_POLL_FALLBACK_MS = 5_000;
const TRACE_CATEGORIES = [
  'toplevel', 'blink', 'blink.user_timing', 'devtools.timeline', 'loading', 'navigation', 'v8', 'cc',
  'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.compile',
];

const profileDir = process.env['KIMI_PERF_CPU_PROFILE_DIR'];
if (profileDir !== undefined) {
  const session = new Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.setSamplingInterval', { interval: SAMPLING_INTERVAL_US });
  session.post('Profiler.start');
  setTimeout(() => {
    session.post('Profiler.stop', (error, result) => {
      if (error !== null) return;
      mkdirSync(profileDir, { recursive: true });
      writeFileSync(join(profileDir, `main-${process.pid}.cpuprofile`), JSON.stringify(result.profile));
    });
  }, PROFILE_MS);
}

export function delayMainForPerf(): void {
  const delayMs = Number(process.env['KIMI_PERF_DELAY_MAIN_MS'] ?? 0);
  const until = performance.now() + delayMs;
  while (performance.now() < until);
}

export function quitOnPerfRequest(onStartupStep: (listener: (entry: { step: string }) => void) => () => void): void {
  const request = process.env['KIMI_PERF_QUIT_FILE'];
  if (request === undefined) return;
  let polling = false;
  const poll = (): void => {
    if (polling) return;
    polling = true;
    setInterval(() => {
      if (!existsSync(request)) return;
      rmSync(request, { force: true });
      app.quit();
    }, QUIT_POLL_MS);
  };
  onStartupStep((entry) => {
    if (entry.step === 'session-visible') poll();
  });
  setTimeout(poll, QUIT_POLL_FALLBACK_MS);
}

const traceFile = process.env['KIMI_PERF_TRACE_FILE'];
if (traceFile !== undefined) {
  app.once('browser-window-created', (_event, win) => {
    const { debugger: devtools } = win.webContents;
    devtools.attach('1.3');
    const readStream = async (handle: string): Promise<string> => {
      const { data, eof } = (await devtools.sendCommand('IO.read', { handle, size: 1_048_576 })) as { data: string; eof: boolean };
      return eof ? data : data + (await readStream(handle));
    };
    devtools.on('message', (_message, method, params: { stream?: string }) => {
      if (method !== 'Tracing.tracingComplete' || params.stream === undefined) return;
      void readStream(params.stream).then((text) => writeFileSync(traceFile, text));
    });
    void devtools.sendCommand('Tracing.start', {
      transferMode: 'ReturnAsStream',
      streamFormat: 'json',
      traceConfig: { includedCategories: TRACE_CATEGORIES },
    });
    setTimeout(() => void devtools.sendCommand('Tracing.end'), TRACE_MS);
  });
}

const activityFile = process.env['KIMI_PERF_ACTIVITY_FILE'];
if (activityFile !== undefined) {
  const lines: string[] = [];
  const note = (kind: string, detail: string, tookMs?: number): void => {
    lines.push(`${Date.now()} +${Math.round(process.uptime() * 1000)} ${kind} ${tookMs === undefined ? '' : `took=${tookMs.toFixed(1)} `}${detail}`);
  };
  const spawn = childProcess.spawn;
  childProcess.spawn = ((command: string, args: readonly string[], options: childProcess.SpawnOptions) => {
    const startedAt = performance.now();
    const child = spawn(command, args, options);
    note('spawn', `${command} ${Array.isArray(args) ? args.join(' ').slice(0, 160) : ''}`, performance.now() - startedAt);
    return child;
  }) as typeof childProcess.spawn;
  subscribe('http.server.request.start', (message) => {
    const { request, response } = message as { request: { method: string; url: string }; response: { once: (event: 'finish', done: () => void) => void } };
    const startedAt = performance.now();
    note('http-start', `${request.method} ${request.url}`);
    response.once('finish', () => note('http-end', `${request.method} ${request.url}`, performance.now() - startedAt));
  });
  setTimeout(() => appendFileSync(activityFile, `${lines.join('\n')}\n`), PROFILE_MS);
}

const rendererProfile = process.env['KIMI_PERF_RENDERER_PROFILE'];
if (rendererProfile !== undefined) {
  app.once('browser-window-created', (_event, win) => {
    const { webContents } = win;
    let started = false;
    webContents.on('did-navigate', (_navigation, url) => {
      if (started || !url.startsWith('app://renderer')) return;
      started = true;
      const { debugger: devtools } = webContents;
      devtools.attach('1.3');
      void devtools.sendCommand('Profiler.enable');
      void devtools.sendCommand('Performance.enable');
      void devtools.sendCommand('Profiler.setSamplingInterval', { interval: SAMPLING_INTERVAL_US });
      void devtools.sendCommand('Profiler.start');
      setTimeout(() => {
        void Promise.all([devtools.sendCommand('Profiler.stop'), devtools.sendCommand('Performance.getMetrics')]).then(([stopped, metrics]) => {
          writeFileSync(rendererProfile, JSON.stringify((stopped as { profile: unknown }).profile));
          writeFileSync(`${rendererProfile}.metrics.json`, JSON.stringify(metrics));
        });
      }, TRACE_MS);
    });
  });
}
