import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, aroundEach, beforeAll, beforeEach, type TestContext, vi } from 'vitest';

import { isolateProcessEnv } from '#/fixtures/env';
import { createTestHome, osHomeEnv, type TestHome } from '#/fixtures/home';
import { installNetworkGuard, type NetworkGuardOptions } from '#/fixtures/network';
import { startKap, type KapHarness, type KapLaunchOptions, type KapRunningServer, type StartKapOptions } from '#/kap/harness';
import { verifyKapInvariants } from '#/kap/invariants';
import { verifyKapRestart } from '#/kap/restart-check';
import { verifyKapSchemas } from '#/kap/schemas';
import { createFakeModel, type FakeModel, type FakeModelOptions } from '#/model/fake-model';
import { startKimiServices, type KimiServices, type KimiServicesOptions } from '#/services/kimi-services';

export type Use<T> = (value: T) => Promise<void>;

export type FixtureDefinition<Context, Value> = (context: Context, use: Use<Value>) => Promise<void>;

export interface ModelFixtures {
  model: FakeModel;
}

export interface HomeFixtures {
  testHome: TestHome;
}

export interface KapFixtures<S extends KapRunningServer> extends ModelFixtures {
  kap: KapHarness<S>;
}

export interface ModelFixtureDefinitions {
  readonly model: FixtureDefinition<TestContext, FakeModel>;
}

export interface HomeFixtureDefinitions {
  readonly testHome: FixtureDefinition<TestContext, TestHome>;
}

export interface KapFixtureDefinitions<S extends KapRunningServer> extends ModelFixtureDefinitions {
  readonly kap: FixtureDefinition<ModelFixtures & TestContext, KapHarness<S>>;
}

export interface KapFixtureOptions<O extends KapLaunchOptions, S extends KapRunningServer> extends Omit<StartKapOptions<O, S>, 'model'> {
  readonly modelOptions?: FakeModelOptions;
  readonly verifyInvariants?: boolean;
  readonly createServerLogger?: (options: { level: 'info'; stream: { write(line: string): void } }) => O['logger'];
}

const verifiedModels = new WeakSet<FakeModel>();
const kapDiagnostics = new WeakMap<FakeModel, () => string>();

export function verifyModelOnce(model: FakeModel): void {
  if (verifiedModels.has(model)) return;
  verifiedModels.add(model);
  model.verify();
}

export function modelFixtures(options: FakeModelOptions = {}): ModelFixtureDefinitions {
  return {
    model: async ({ onTestFailed, task }, use) => {
      const model = createFakeModel(options);
      onTestFailed(() => {
        const describeKap = kapDiagnostics.get(model);
        process.stderr.write(`${task.name}\n${describeKap?.() ?? describeModel(model)}\n`);
      });
      try {
        await use(model);
        verifyModelOnce(model);
      } finally {
        await model.close();
      }
    },
  };
}

export function homeFixtures(): HomeFixtureDefinitions {
  return {
    testHome: async ({ task }, use) => {
      const home = await createTestHome(slug(task.name));
      try {
        await use(home);
      } finally {
        await home.remove();
      }
    },
  };
}

export function kapFixtures<O extends KapLaunchOptions, S extends KapRunningServer>(options: KapFixtureOptions<O, S>): KapFixtureDefinitions<S> {
  const { modelOptions, createServerLogger, verifyInvariants, ...kapOptions } = options;
  return {
    ...modelFixtures(modelOptions),
    kap: async ({ model, task }, use) => {
      const frames: string[] = [];
      const logs: string[] = [];
      let modelBeforeShutdown: string | undefined;
      const capture = kapOptions.serverOptions?.logger === undefined && kapOptions.serverOptions?.logLevel === undefined ? createServerLogger : undefined;
      const logger = capture?.({ level: 'info', stream: { write: (line) => appendDiagnostic(logs, summarizeLog(line)) } });
      kapDiagnostics.set(model, () => {
        const emptyLogs = logger === undefined ? '(no diagnostic logger configured)' : '(none received)';
        return [
          modelBeforeShutdown ?? describeModel(model),
          'KAP WebSocket frames:', frames.join('\n') || '(none received)',
          'KAP server logs:', logs.join('\n') || emptyLogs,
        ].join('\n');
      });
      const kap = await startKap({
        ...kapOptions,
        model,
        startServer: (launch: O) => kapOptions.startServer(logger === undefined ? launch : { ...launch, logger }),
        onFrame(frame) {
          const { type, session_id, agent_id, turn_id, item_id, code } = frame;
          appendDiagnostic(frames, JSON.stringify({ type, session_id, agent_id, turn_id, item_id, code }));
          kapOptions.onFrame?.(frame);
        },
      });
      try {
        await use(kap);
        verifyModelOnce(model);
        if (verifyInvariants === true && task.result?.state !== 'fail') {
          await verifyKapInvariants(kap);
          await verifyKapSchemas(kap);
          model.verify();
          await verifyKapRestart(kap, model);
        }
      } finally {
        modelBeforeShutdown = describeModel(model);
        await kap.close();
      }
    },
  };
}

function appendDiagnostic(lines: string[], line: string): void {
  if (lines.length === 32) lines.shift();
  lines.push(line.slice(0, 500));
}

function summarizeLog(line: string): string {
  try {
    const { level, msg, reqId } = JSON.parse(line) as { level?: number; msg?: string; reqId?: string };
    return JSON.stringify({ level, msg, reqId });
  } catch {
    return '(unstructured log entry)';
  }
}

export interface IsolatedTestProcessOptions {
  readonly keep?: readonly string[];
  readonly set?: Readonly<Record<string, string | undefined>>;
  readonly network?: NetworkGuardOptions;
}

export function useIsolatedTestProcess(options: IsolatedTestProcessOptions = {}): void {
  const systemTemp = tmpdir();
  const root = mkdtempSync(join(realpathSync(systemTemp), 'testkit-process-'));
  const temp = mkdtempSync(join(systemTemp, 'tk-'));
  const homeEnv = osHomeEnv(root);
  for (const appData of [homeEnv.APPDATA, homeEnv.LOCALAPPDATA]) mkdirSync(appData, { recursive: true });
  const tempEnv = { TMPDIR: temp, TMP: temp, TEMP: temp };
  const restoreEnv = isolateProcessEnv({ keep: options.keep, set: { ...homeEnv, ...tempEnv, ...options.set } });
  afterAll(() => {
    restoreEnv();
    for (const dir of [temp, root]) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  useNetworkGuard(options.network);
  beforeEach(restoreStubs);
  afterEach(restoreStubs);
  afterEach(failPassingRetry);
}

export function useKimiServices(options: KimiServicesOptions = {}): () => KimiServices {
  let services: KimiServices | undefined;
  let previousBaseUrl: string | undefined;
  beforeAll(async () => {
    services = await startKimiServices(options);
    previousBaseUrl = process.env['KIMI_CODE_BASE_URL'];
    process.env['KIMI_CODE_BASE_URL'] = services.baseUrl;
  });
  afterEach(async () => {
    if (services === undefined) return;
    try {
      services.verify();
    } finally {
      await services.reset();
    }
  });
  afterAll(async () => {
    if (previousBaseUrl === undefined) delete process.env['KIMI_CODE_BASE_URL'];
    else process.env['KIMI_CODE_BASE_URL'] = previousBaseUrl;
    if (services === undefined) return;
    try {
      services.verify();
    } finally {
      await services.close();
    }
  });
  return () => {
    if (services === undefined) throw new Error('useKimiServices() is only ready inside tests, after its beforeAll hook started the fake services.');
    return services;
  };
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

export function describeModel(model: FakeModel): string {
  const lines = ['testkit fake model state:'];
  for (const request of model.requests()) {
    lines.push(
      `  #${request.index} ${request.lane}[${request.laneIndex}] ${request.protocol} ${request.state} step=${request.step?.label ?? 'none'} first user text=${JSON.stringify(request.firstUserText.slice(0, 120))}`,
    );
  }
  for (const problem of model.problems()) lines.push(`  problem: ${problem}`);
  return lines.join('\n');
}

function slug(name: string): string {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `testkit-${cleaned.slice(0, 40) || 'test'}`;
}
