import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';

import {
  initialVisibility,
  isImportableClientKind,
  isVisibleToClient,
  VISIBILITY_CLIENT_KINDS,
  type ClientKind,
  type ImportableClientKind,
  type VisibilityClientKind,
} from './clientKind';

export const SESSION_IMPORT_HINT_KEY = 'session-import-hint.json';

const HINT_VERSION = 1;

interface SessionImportHintDocument {
  readonly version?: unknown;
  readonly client_kinds?: unknown;
}

type HintBootstrap = Pick<IBootstrapService, 'scope'>;

const recordedKinds = new WeakMap<IAtomicDocumentStore, ReadonlySet<ImportableClientKind>>();
const pendingMarks = new WeakMap<IAtomicDocumentStore, Promise<void>>();

async function readRecordedKinds(
  docs: IAtomicDocumentStore,
  bootstrap: HintBootstrap,
): Promise<ImportableClientKind[]> {
  const hint = await docs
    .get<SessionImportHintDocument>(bootstrap.scope('cache'), SESSION_IMPORT_HINT_KEY)
    .catch(() => undefined);
  if (hint?.version !== HINT_VERSION || !Array.isArray(hint.client_kinds)) return [];
  return [...new Set(hint.client_kinds.filter(isImportableClientKind))];
}

function isRestricted(visibility: readonly VisibilityClientKind[] | undefined): boolean {
  return visibility !== undefined && VISIBILITY_CLIENT_KINDS.some((kind) => !visibility.includes(kind));
}

export async function readSessionImportHint(
  docs: IAtomicDocumentStore,
  bootstrap: HintBootstrap,
  target: VisibilityClientKind,
): Promise<ImportableClientKind[]> {
  const kinds = await readRecordedKinds(docs, bootstrap);
  return kinds.filter((kind) => !isVisibleToClient(initialVisibility(kind), target));
}

export function markSessionImportHint(
  docs: IAtomicDocumentStore,
  bootstrap: HintBootstrap,
  clientKind: ClientKind | undefined,
  visibility: readonly VisibilityClientKind[] | undefined,
): Promise<void> {
  if (!isImportableClientKind(clientKind) || !isRestricted(visibility)) return Promise.resolve();
  if (recordedKinds.get(docs)?.has(clientKind) === true) return Promise.resolve();
  const previous = pendingMarks.get(docs) ?? Promise.resolve();
  const task = previous.then(async () => {
    if (recordedKinds.get(docs)?.has(clientKind) === true) return;
    try {
      const kinds = await readRecordedKinds(docs, bootstrap);
      if (!kinds.includes(clientKind)) {
        await docs.set(bootstrap.scope('cache'), SESSION_IMPORT_HINT_KEY, {
          version: HINT_VERSION,
          client_kinds: [...kinds, clientKind],
        });
      }
      recordedKinds.set(docs, new Set([...(recordedKinds.get(docs) ?? []), ...kinds, clientKind]));
    } catch {}
  });
  pendingMarks.set(docs, task);
  void task.finally(() => {
    if (pendingMarks.get(docs) === task) pendingMarks.delete(docs);
  });
  return task;
}
