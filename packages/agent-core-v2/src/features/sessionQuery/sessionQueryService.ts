import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  ISessionIndex,
  PARENT_SESSION_ID_KEY,
  type SessionSummary,
} from '#/app/sessionIndex/sessionIndex';
import { IWorkspaceLifecycleService } from '#/app/workspaceLifecycle/workspaceLifecycle';
import { Error2 } from '#/errors';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { SessionSearchCursor } from './cursor';
import { SessionQueryErrors } from './errors';
import { SessionEventIndex } from './eventIndex';
import { filterSessionResults, materializeSessionResultFilters } from './filters';
import { traceLineage } from './lineage';
import {
  bestEventMatch,
  filterSessionEvents,
  searchEventDocuments,
  sessionQueryTerms,
} from './search';
import type {
  SessionEventSearchDocument,
  SessionEventResultFilter,
  SessionEventSearchPage,
  SessionEventSearchRequest,
  SessionLineageTrace,
  SessionRecord,
  SessionResultFilter,
  SessionSearchHit,
  SessionSearchPage,
  SessionSearchRequest,
} from './types';

export interface ISessionQueryService {
  readonly _serviceBrand: undefined;

  listSessions(filters?: readonly SessionResultFilter[]): Promise<SessionRecord[]>;

  getSession(sessionId: string): Promise<SessionRecord>;

  traceLineage(sessionId: string): Promise<SessionLineageTrace>;

  filterEvents(
    sessionId: string,
    filters?: readonly SessionEventResultFilter[],
  ): Promise<readonly SessionEventSearchDocument[]>;

  searchEvents(request: SessionEventSearchRequest): Promise<SessionEventSearchPage>;

  searchSessions(request: SessionSearchRequest): Promise<SessionSearchPage<SessionSearchHit>>;
}

export const ISessionQueryService: ServiceIdentifier<ISessionQueryService> =
  createDecorator<ISessionQueryService>('sessionQueryService');

const SESSION_INDEX_PREPARE_DEADLINE_MS = 10_000;

export class SessionQueryService extends Service implements ISessionQueryService {
  declare readonly _serviceBrand: undefined;

  private readonly events: SessionEventIndex;

  constructor(
    @ISessionIndex private readonly index: ISessionIndex,
    @IWorkspaceLifecycleService private readonly lifecycle: IWorkspaceLifecycleService,
    @IBootstrapService bootstrap: IBootstrapService,
    @IAppendLogStore log: IAppendLogStore,
    @IFileSystemStorageService storage: IFileSystemStorageService,
    @ILogService private readonly logger: ILogService,
  ) {
    super();
    this.events = new SessionEventIndex(bootstrap, log, storage);
  }

  async listSessions(filters: readonly SessionResultFilter[] = []): Promise<SessionRecord[]> {
    const records = await this.listCorpus();
    return filterSessionResults(records, materializeSessionResultFilters(filters));
  }

  async getSession(sessionId: string): Promise<SessionRecord> {
    const records = await this.listCorpus();
    const record = records.find((candidate) => candidate.id === sessionId);
    if (record === undefined) {
      throw new Error2(
        SessionQueryErrors.codes.SESSION_QUERY_SESSION_NOT_FOUND,
        `session "${sessionId}" not found`,
      );
    }
    return record;
  }

  async traceLineage(sessionId: string): Promise<SessionLineageTrace> {
    const records = await this.listCorpus();
    if (!records.some((record) => record.id === sessionId)) {
      throw new Error2(
        SessionQueryErrors.codes.SESSION_QUERY_SESSION_NOT_FOUND,
        `session "${sessionId}" not found`,
      );
    }
    return traceLineage(records, sessionId);
  }

  async filterEvents(
    sessionId: string,
    filters: readonly SessionEventResultFilter[] = [],
  ): Promise<readonly SessionEventSearchDocument[]> {
    const documents = await this.eventDocumentsOf(sessionId);
    return filterSessionEvents(documents, filters);
  }

  async searchEvents(request: SessionEventSearchRequest): Promise<SessionEventSearchPage> {
    const documents = await this.eventDocumentsOf(request.sessionId);
    const filtered = filterSessionEvents(documents, request.filters ?? []);
    const { items, nextCursor } = searchEventDocuments(
      filtered,
      request.query,
      request.limit,
      request.cursor,
    );
    return { sessionId: request.sessionId, items, nextCursor };
  }

  async searchSessions(
    request: SessionSearchRequest,
  ): Promise<SessionSearchPage<SessionSearchHit>> {
    const queryTerms = sessionQueryTerms(request.query);
    const records = await this.listSessions(request.sessionFilters);
    const candidates =
      request.sessionFilters === undefined || request.sessionFilters.length === 0
        ? records.filter((record) => record.live)
        : records;
    const limit = Math.min(Math.max(1, Math.trunc(request.limit ?? 10)), 100);
    const offset = request.cursor?.offset ?? 0;
    const keep = offset + limit + 1;
    const hits: SessionSearchHit[] = [];
    for (const record of candidates) {
      const events = await this.events.eventsOf(record.workspaceId, record.id);
      const filtered = filterSessionEvents(events, request.eventFilters ?? []);
      const bestMatch = bestEventMatch(filtered, queryTerms);
      if (bestMatch === undefined) continue;
      hits.push({ ...record, bestMatch });
      if (hits.length > keep) {
        hits.sort((a, b) => b.bestMatch.time - a.bestMatch.time);
        hits.length = keep;
      }
    }
    hits.sort((a, b) => b.bestMatch.time - a.bestMatch.time);
    const page = hits.slice(offset, offset + limit);
    const nextCursor =
      offset + limit < hits.length ? SessionSearchCursor(offset + limit) : undefined;
    return { items: page, nextCursor };
  }

  private async eventDocumentsOf(sessionId: string): Promise<SessionEventSearchDocument[]> {
    const record = await this.getSession(sessionId);
    return this.events.eventsOf(record.workspaceId, sessionId);
  }

  private async listCorpus(): Promise<SessionRecord[]> {
    const status = this.index.status();
    let indexPending = false;
    if (status.state !== 'ready') {
      const prepared = await this.index.prepare({
        deadlineMs: SESSION_INDEX_PREPARE_DEADLINE_MS,
      });
      if (prepared.state === 'preparing') {
        indexPending = true;
        this.logger.warn(
          'session index prepare deadline expired; serving authoritative reads until the read model is ready',
          { deadlineMs: SESSION_INDEX_PREPARE_DEADLINE_MS },
        );
      }
    }
    const summaries = await this.listAllSummaries();
    const liveIds = new Set<string>();
    for (const handle of this.lifecycle.handlers.list()) {
      for (const sessionId of this.lifecycle.sessions.list(handle.id)) {
        liveIds.add(sessionId);
      }
    }
    const byId = new Map<string, SessionSummary>();
    for (const summary of summaries) byId.set(summary.id, summary);
    return [...byId.values()]
      .map((summary) => toSessionRecord(summary, liveIds.has(summary.id), indexPending))
      .toSorted(compareRecords);
  }

  private async listAllSummaries(): Promise<SessionSummary[]> {
    const out: SessionSummary[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await this.index.listRecent({ before, includeArchived: true });
      out.push(...page.items);
      if (page.nextCursor === undefined) return out;
      before = page.nextCursor;
    }
  }
}

function toSessionRecord(
  summary: SessionSummary,
  live: boolean,
  indexPending: boolean,
): SessionRecord {
  const record: SessionRecord = {
    id: summary.id,
    workspaceId: summary.workspaceId,
    cwd: summary.cwd,
    createdAt: summary.createdAt,
    parentSessionId: parentSessionIdOf(summary),
    live,
    persisted: true,
  };
  return indexPending ? { ...record, indexPending: true } : record;
}

function parentSessionIdOf(summary: SessionSummary): string | undefined {
  const raw = summary.custom?.[PARENT_SESSION_ID_KEY];
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}

function compareRecords(a: SessionRecord, b: SessionRecord): number {
  return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
}
