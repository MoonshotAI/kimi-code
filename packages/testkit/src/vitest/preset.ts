import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';

import { afterAll, afterEach, aroundEach, beforeEach, expect, type TestContext, vi } from 'vitest';

import { TestkitError } from '#/errors';
import { isolateProcessEnv } from '#/fixtures/env';
import { osHomeEnv, REMOVE_RETRY_BUDGET_MS, removeDirectory, UNUSUAL_PATH_PART } from '#/fixtures/home';
import { installNetworkGuard, type NetworkGuardOptions } from '#/fixtures/network';

export interface IsolatedTestProcessOptions {
  readonly keep?: readonly string[];
  readonly set?: Readonly<Record<string, string | undefined>>;
  readonly network?: NetworkGuardOptions;
}

export function useIsolatedTestProcess(options: IsolatedTestProcessOptions = {}): void {
  const systemTemp = tmpdir();
  const resolvedTemp = realpathSync.native(systemTemp);
  const root = mkdtempSync(join(resolvedTemp, `testkit-process${UNUSUAL_PATH_PART}-`));
  const temp = mkdtempSync(join(process.platform === 'win32' ? resolvedTemp : systemTemp, `tk${UNUSUAL_PATH_PART}-`));
  const homeEnv = osHomeEnv(root);
  for (const appData of [homeEnv.APPDATA, homeEnv.LOCALAPPDATA]) mkdirSync(appData, { recursive: true });
  const tempEnv = { TMPDIR: temp, TMP: temp, TEMP: temp };
  const restoreEnv = isolateProcessEnv({ keep: options.keep, set: { ...homeEnv, ...tempEnv, ...options.set } });
  afterAll(async () => {
    restoreEnv();
    reportMsysProcesses(temp);
    const removals = await Promise.allSettled([removeProcessDirectory(temp), removeProcessDirectory(root)]);
    const errors: unknown[] = [];
    for (const result of removals) {
      if (result.status === 'rejected') errors.push(result.reason);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) {
      throw new TestkitError(errors.map(String).join('\n'), { cause: new AggregateError(errors) });
    }
  });
  useNetworkGuard(options.network);
  beforeEach(restoreStubs);
  afterEach(restoreStubs);
  afterEach(failPassingRetry);
}

function reportMsysProcesses(temp: string): void {
  if (process.platform !== 'win32') return;
  const file = expect.getState().testPath ?? '?';
  const listed = spawnSync('C:\\Windows\\System32\\tasklist.exe', ['/m', 'msys-2.0.dll', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
  const pids = [...listed.stdout.matchAll(/^"[^"]+","(\d+)"/gm)].map((match) => match[1]);
  let detail = '';
  if (pids.length > 0) {
    detail = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process | Where-Object { @(${pids.join(',')}) -contains $_.ProcessId } | ForEach-Object { "$($_.ProcessId) parent=$($_.ParentProcessId) started=$($_.CreationDate.ToString('HH:mm:ss')) $($_.CommandLine)" }`,
    ], { encoding: 'utf8', windowsHide: true }).stdout.trim().replaceAll(/\r?\n/g, ' || ').slice(0, 1500);
  }
  process.stderr.write(`PROBE ${new Date().toISOString()} ${basename(temp)} ${file} msys=${pids.length} ${detail}\n`);
}

async function removeProcessDirectory(path: string): Promise<void> {
  let firstError: string | undefined;
  const pending = setTimeout(() => {
    const detail = firstError ? `first error: ${firstError}` : 'first removal still pending';
    process.stderr.write(`testkit: still removing ${basename(path)} after ${REMOVE_RETRY_BUDGET_MS} ms (${detail})\n`);
  }, REMOVE_RETRY_BUDGET_MS);
  pending.unref();
  try {
    await removeDirectory(path, error => { firstError = error.code ?? error.name; });
  } finally {
    clearTimeout(pending);
  }
}

function restoreStubs(): void {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
}

function failPassingRetry({ task }: TestContext): void {
  if ((task.result?.retryCount ?? 0) > 0 && task.result?.state === 'pass') {
    throw new Error(`"${task.name}" failed and then passed on retry, so it is flaky. Find the cause instead of relying on the retry.`);
  }
}

export function useNetworkGuard(options: NetworkGuardOptions = {}): void {
  aroundEach(async (runTest, { onTestFinished }) => {
    const guard = installNetworkGuard(options);
    try {
      onTestFinished(() => guard.assertNoViolations());
      await runTest();
    } finally {
      guard.uninstall();
    }
  });
}
