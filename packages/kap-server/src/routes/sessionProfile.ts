import {
  CHILD_SESSION_KIND_KEY,
  ErrorCodes,
  Error2,
  ISessionContext,
  ISessionMetadata,
  listedVisibility,
  PARENT_SESSION_ID_KEY,
  resumeSessionById,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import type { UpdateSessionProfileRequest } from '@moonshot-ai/agent-core-v2/app/sessionLegacy/sessionProtocol';
import { workspaceRootOf } from '../services/workspaceVisibility';
import type { SessionWireFields } from './sessions';

import { SESSION_WORKTREE_METADATA_KEY } from '../services/worktrees/sessionWorktreeState';

const RESERVED_METADATA_KEYS: ReadonlySet<string> = new Set([
  'cwd',
  'goal',
  PARENT_SESSION_ID_KEY,
  CHILD_SESSION_KIND_KEY,
  SESSION_WORKTREE_METADATA_KEY,
]);

export function customSessionMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(metadata ?? {}).filter(([key]) => !RESERVED_METADATA_KEYS.has(key)),
  );
}

function reservedSessionMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(metadata ?? {}).filter(([key]) => RESERVED_METADATA_KEYS.has(key)),
  );
}

export async function updateSessionProfile(
  core: Scope,
  sessionId: string,
  body: Pick<UpdateSessionProfileRequest, 'title' | 'metadata'>,
): Promise<SessionWireFields & { readonly root: string }> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  const metadata = session.accessor.get(ISessionMetadata);

  if (typeof body.title === 'string') {
    await metadata.setTitle(body.title);
  }

  if (body.metadata !== undefined && Object.keys(body.metadata).length > 0) {
    const stored = (await metadata.read()).custom;
    await metadata.update({
      custom: { ...customSessionMetadata(body.metadata), ...reservedSessionMetadata(stored) },
    });
  }

  const meta = await metadata.read();
  const ctx = session.accessor.get(ISessionContext);
  return {
    id: meta.id,
    projectId: ctx.workspaceId,
    workspaceRoot: await workspaceRootOf(core, ctx.workspaceId),
    environmentId: meta.environmentId,
    environmentCwd: meta.environmentCwd,
    root: metadata.effectiveCwd,
    title: meta.title,
    lastPrompt: meta.lastPrompt,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    archived: meta.archived,
    archivedAt: meta.archivedAt,
    custom: meta.custom,
    clientKind: meta.clientKind,
    visibility: listedVisibility(meta),
    kimiProjectId: meta.kimiProjectId,
  };
}
