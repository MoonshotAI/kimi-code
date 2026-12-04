import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';

export const HIDDEN_CLI_SESSIONS_MARKER_KEY = 'cli-sessions.json';

const MARKER_VERSION = 1;

interface HiddenCliSessionsMarker {
  readonly version?: unknown;
  readonly has_hidden_cli_sessions?: unknown;
}

const markedStores = new WeakSet<IAtomicDocumentStore>();
const pendingMarks = new WeakMap<IAtomicDocumentStore, Promise<void>>();

function isMarked(marker: HiddenCliSessionsMarker | undefined): boolean {
  return marker?.version === MARKER_VERSION && marker.has_hidden_cli_sessions === true;
}

export async function hasHiddenCliSessions(
  docs: IAtomicDocumentStore,
  bootstrap: Pick<IBootstrapService, 'scope'>,
): Promise<boolean> {
  if (markedStores.has(docs)) return true;
  const marker = await docs
    .get<HiddenCliSessionsMarker>(bootstrap.scope('cache'), HIDDEN_CLI_SESSIONS_MARKER_KEY)
    .catch(() => undefined);
  if (!isMarked(marker)) return false;
  markedStores.add(docs);
  return true;
}

export function markHiddenCliSession(
  docs: IAtomicDocumentStore,
  bootstrap: Pick<IBootstrapService, 'scope'>,
): Promise<void> {
  if (markedStores.has(docs)) return Promise.resolve();
  const pending = pendingMarks.get(docs);
  if (pending !== undefined) return pending;
  const task = (async () => {
    try {
      if (await hasHiddenCliSessions(docs, bootstrap)) return;
      await docs.set(bootstrap.scope('cache'), HIDDEN_CLI_SESSIONS_MARKER_KEY, {
        version: MARKER_VERSION,
        has_hidden_cli_sessions: true,
      });
      markedStores.add(docs);
    } catch {
    } finally {
      pendingMarks.delete(docs);
    }
  })();
  pendingMarks.set(docs, task);
  return task;
}
