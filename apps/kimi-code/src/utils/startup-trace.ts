import { appendFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export function defaultStartupTraceLogPath(): string {
  return path.join(tmpdir(), 'kimi-startup-trace.log');
}

const enabled =
  process.env['KIMI_STARTUP_TRACE'] !== undefined && process.env['KIMI_STARTUP_TRACE'] !== '';
const logPath = process.env['KIMI_STARTUP_TRACE_LOG'] ?? defaultStartupTraceLogPath();
const t0 = performance.now();
let prepared = false;

export function startupTrace(label: string): void {
  if (!enabled) return;
  if (!prepared) {
    prepared = true;
    try {
      mkdirSync(path.dirname(logPath), { recursive: true });
      appendFileSync(logPath, `--- ${new Date().toISOString()} pid=${process.pid} ---\n`);
    } catch {}
  }
  try {
    appendFileSync(logPath, `${(performance.now() - t0).toFixed(0).padStart(7)}ms ${label}\n`);
  } catch {}
}
