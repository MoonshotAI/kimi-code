import { resumeSessionById } from '#/app/sessionManager/sessionLookup';
import { IAgentFileHistoryService } from '#/features/fileHistory/fileHistory';

import { KapError } from '../errors/kapError';
import { ensureMainAgent } from '../mainAgent';
import { ErrorCode } from '../protocol/error-codes';
import type {
  FileHistoryChangesQuery,
  FileHistoryChangesResponse,
  FileHistoryContentQuery,
  FileHistoryContentResponse,
} from '../protocol/rest-file-history';
import type { KapOperationContext } from './context';

async function fileHistoryOf({ core }: KapOperationContext, sessionId: string): Promise<IAgentFileHistoryService> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  return (await ensureMainAgent(session)).accessor.get(IAgentFileHistoryService);
}

/** The files one turn changed, and whether that turn was recorded at all. */
export async function listTurnFileChanges(
  context: KapOperationContext,
  { session_id }: { readonly session_id: string },
  query: FileHistoryChangesQuery,
): Promise<FileHistoryChangesResponse> {
  const history = await fileHistoryOf(context, session_id);
  return {
    changes: await history.changes(query.turn_number),
    recorded: await history.turnRecorded(query.turn_number),
  };
}

/** A file's content as captured at a turn's checkpoint; null when nothing was captured. */
export async function readTurnFileContent(
  context: KapOperationContext,
  { session_id }: { readonly session_id: string },
  query: FileHistoryContentQuery,
): Promise<FileHistoryContentResponse> {
  const history = await fileHistoryOf(context, session_id);
  return { content: (await history.contentAt(query.turn_number, query.path, query.phase)) ?? null };
}
