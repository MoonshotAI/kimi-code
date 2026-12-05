import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, aroundEach, beforeEach, expect, type TestContext, vi } from 'vitest';

import { isolateProcessEnv } from '#/fixtures/env';
import { osHomeEnv, UNUSUAL_PATH_PART } from '#/fixtures/home';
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
  afterAll(() => {
    restoreEnv();
    for (const dir of [temp, root]) {
      const files = readdirSync(dir, { recursive: true }).length;
      const started = performance.now();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      console.error(`DIAG preset cleanup ${Math.round(performance.now() - started)}ms entries=${files} ${expect.getState().testPath ?? ''}`);
    }
  });
  useNetworkGuard(options.network);
  beforeEach(restoreStubs);
  afterEach(restoreStubs);
  afterEach(failPassingRetry);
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
