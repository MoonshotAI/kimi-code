import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { launchChannel, logsDir } from './log';
import type { EngineProcessExitEvent } from './telemetry-events';
import { trackDesktopEvent } from './track';

function heldExitPath(): string {
  return join(logsDir(), `desktop-engine-exit-${launchChannel()}.json`);
}

function asExitEvent(value: unknown): EngineProcessExitEvent | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const numbers = ['exit_code', 'uptime_ms', 'restart_count'] as const;
  if (typeof record['reason'] !== 'string' || typeof record['will_restart'] !== 'boolean') return null;
  if (numbers.some((key) => typeof record[key] !== 'number' || !Number.isFinite(record[key]))) return null;
  const workingSet = record['working_set_bytes'];
  return {
    reason: record['reason'],
    exit_code: record['exit_code'] as number,
    uptime_ms: record['uptime_ms'] as number,
    restart_count: record['restart_count'] as number,
    will_restart: record['will_restart'],
    ...(typeof workingSet === 'number' && Number.isFinite(workingSet) ? { working_set_bytes: workingSet } : {}),
  };
}

export function reportEngineExit(event: EngineProcessExitEvent): void {
  if (event.will_restart) {
    trackDesktopEvent('engine_process_exit', event);
    return;
  }
  const path = heldExitPath();
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(event));
  } catch {}
}

export function reportHeldEngineExit(): void {
  const path = heldExitPath();
  let held: EngineProcessExitEvent | null;
  try {
    held = asExitEvent(JSON.parse(readFileSync(path, 'utf-8')));
  } catch {
    return;
  }
  try {
    rmSync(path, { force: true });
  } catch {
    return;
  }
  if (held !== null) trackDesktopEvent('engine_process_exit', held);
}
