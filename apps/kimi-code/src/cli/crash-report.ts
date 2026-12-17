import { appendFileSync, mkdirSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

import { extractError, formatEntry } from '@moonshot-ai/agent-core-v2/_base/log/formatter';
import { resolveGlobalLogPath } from '@moonshot-ai/agent-core-v2/_base/log/logConfig';

export type RuntimeCrashKind = 'uncaughtException' | 'unhandledRejection';

export interface RuntimeCrashReport {
  readonly logPath: string;
  readonly logText: string;
  readonly terminalText: string;
}

export function buildRuntimeCrashReport(
  homeDir: string,
  kind: RuntimeCrashKind,
  reason: unknown,
): RuntimeCrashReport {
  const logPath = resolveGlobalLogPath(homeDir);
  const error = reason instanceof Error ? reason : new Error(String(reason));
  let detail: string;
  try {
    detail = formatEntry({
      t: Date.now(),
      level: 'error',
      msg: `${kind}, restoring terminal and exiting`,
      error: extractError(error),
    }).text;
  } catch {
    detail = error.stack ?? error.message;
  }
  return {
    logPath,
    logText: `${detail}\n`,
    terminalText: `${detail}\nSee log: ${logPath}\n`,
  };
}

export function persistRuntimeCrashLogSync(logPath: string, logText: string): void {
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, logText, 'utf8');
  } catch {}
}

export function writeRuntimeCrashTerminalSync(terminalText: string): void {
  try {
    writeSync(process.stderr.fd, terminalText);
  } catch {}
}
