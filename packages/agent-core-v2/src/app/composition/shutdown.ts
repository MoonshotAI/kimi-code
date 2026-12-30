import type { Scope } from '#/_base/di/scope';
import { drainLogCloses } from '#/_base/log/logService';
import { drainCommandStops } from '#/agent/tools/os/bash/commandStops';
import { ISessionIndexMirror } from '#/app/sessionIndex/sessionIndex';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { IMcpOAuthService } from '#/features/mcp/app/mcpConfig/oauthService';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

export interface ShutdownAppOptions {
  readonly beforeDispose?: () => void | Promise<void>;
}

interface ShutdownServices {
  readonly sessionIndexMirror: ISessionIndexMirror;
  readonly mcpOAuth: { shutdown(): Promise<void> };
  readonly appendLogStore: IAppendLogStore;
  readonly sessionLocks: ISessionLockService;
}

const shutdownServicesByApp = new WeakMap<Scope, ShutdownServices>();

function shutdownServices(app: Scope): ShutdownServices {
  const known = shutdownServicesByApp.get(app);
  if (known !== undefined) return known;
  const services: ShutdownServices = {
    sessionIndexMirror: app.accessor.get(ISessionIndexMirror),
    mcpOAuth: app.accessor.get(IMcpOAuthService),
    appendLogStore: app.accessor.get(IAppendLogStore),
    sessionLocks: app.accessor.get(ISessionLockService),
  };
  shutdownServicesByApp.set(app, services);
  return services;
}

export function prepareAppShutdown(app: Scope): void {
  shutdownServices(app);
}

export async function shutdownApp(app: Scope, options: ShutdownAppOptions = {}): Promise<void> {
  const { sessionIndexMirror, mcpOAuth, appendLogStore, sessionLocks } = shutdownServices(app);
  await drainSessionMetadataWrites();
  await sessionIndexMirror.drain();
  await mcpOAuth.shutdown();
  await options.beforeDispose?.();
  app.dispose();
  await app.instantiation.disposeAsync();
  await appendLogStore.drainRetirements();
  await drainSessionIndexMirror();
  await drainQueryStoreDisposals();
  await drainSessionMetadataWrites();
  sessionLocks.releaseAll();
  await drainLogCloses();
  await drainCommandStops();
}
