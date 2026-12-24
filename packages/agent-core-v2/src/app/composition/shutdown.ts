import type { Scope } from '#/_base/di/scope';
import { drainLogCloses } from '#/_base/log/logService';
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

export async function shutdownApp(app: Scope, options: ShutdownAppOptions = {}): Promise<void> {
  const sessionIndexMirror = app.accessor.get(ISessionIndexMirror);
  const mcpOAuth = app.accessor.get(IMcpOAuthService);
  const appendLogStore = app.accessor.get(IAppendLogStore);
  const sessionLocks = app.accessor.get(ISessionLockService);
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
}
