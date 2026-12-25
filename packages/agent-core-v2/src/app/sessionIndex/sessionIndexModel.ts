import type { QueryFilter } from '#/persistence/interface/queryStore';

export const SESSION_INDEX_MANIFEST = 'sessionIndex';

export const SESSION_INDEX_SCHEMA_VERSION = 5;

export const SESSION_COLLECTION = 'session';

export const SESSION_INDEX_PROJECTION_LOCK_ID = 'session-index-projection';

/** The rows of project chats: `isProjectChat` as a query. */
export const PROJECT_CHAT_FILTER: QueryFilter = {
  $or: [
    { kimiProjectId: { $exists: true } },
    { visibility: { $onlyVisibleTo: 'acp' }, clientKind: { $ne: 'acp' } },
  ],
};
