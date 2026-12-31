import { createRequire } from 'node:module';

import type { EngineHost } from './engine-host';
import { bridgeEngineLog, serveEngineBridge } from './host-bridge';
import { utilityParentPort } from './rpc';

const PARENT_CHECK_INTERVAL_MS = 5_000;

type ParentPort = Parameters<typeof utilityParentPort>[0];

function exitWithParent(parentPid: number, engine: EngineHost): void {
  const timer = setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return;
      clearInterval(timer);
      engine.killTrackedProcessesSync();
      process.exit(0);
    }
  }, PARENT_CHECK_INTERVAL_MS);
  timer.unref();
}

const parentPort = (process as NodeJS.Process & { readonly parentPort?: ParentPort }).parentPort;
if (parentPort === undefined) throw new Error('The Kimi Code engine must run in an Electron utility process');

serveEngineBridge(utilityParentPort(parentPort), async (request, { main, browser }) => {
  const load = createRequire(import.meta.url);
  for (const preload of request.preloads) load(preload);
  const [{ createEngineHost }, { createEngineServerLogger }] = await Promise.all([
    import('./engine-host'),
    import('./server-log'),
  ]);
  const engine = await createEngineHost({
    info: request.info,
    log: bridgeEngineLog(main),
    authSecret: request.authSecret,
    logger: createEngineServerLogger(request.info.packaged, (payload) => main.notify('serverLog', payload)),
    webAssetsDir: request.webAssetsDir,
    corsOrigins: request.corsOrigins,
    port: request.port,
    browser,
    resolveProxy: (url) => main.request('resolveProxy', [url]),
    onSessionDeleted: (sessionId) => main.notify('sessionDeleted', sessionId),
    onBrowserPolicyInputs: (inputs) => main.notify('browserPolicyInputs', inputs),
  });
  exitWithParent(request.parentPid, engine);
  return engine;
});
