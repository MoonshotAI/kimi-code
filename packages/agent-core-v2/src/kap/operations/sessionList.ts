import { createHash } from 'node:crypto';

import type { Scope } from '#/_base/di/scope';
import { IMPORTABLE_CLIENT_KINDS, type VisibilityClientKind } from '#/app/clientKind/clientKind';
import { IEnvironmentService } from '#/app/environment/environment';
import { IEventService } from '#/app/event/event';
import { IProjectAliases } from '#/app/projectAliases/projectAliases';
import { ISessionIndex, ISessionIndexMirror, type SessionSummary } from '#/app/sessionIndex/sessionIndex';
import { environmentBindingId, LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { EnvironmentError } from '#/environment/environmentRegistry';
import { InvalidGroupCursorError } from '#/persistence/interface/queryStore';
import { setSessionArchivedBatch } from '#/project/sessionLifecycle/coldSessionArchive';
import { importSessionsBatch } from '#/project/sessionLifecycle/importSessions';
import { IGitService, type FsPullRequest } from '#/app/git/git';
import { GitService } from '#/app/git/gitService';
import { SessionMetaUpdated } from '#/session/sessionMetadata/sessionMetaEvents';
import { sessionWorkDir } from '#/session/workspaceContext/workspaceRoots';

import { ErrorCode } from '../protocol/error-codes';
import {
  parseSessionFields,
  parseSessionIncludeDomains,
  type BatchSessionsRequest,
  type BatchSessionsResponse,
  type ImportableSessionsQuery,
  type ImportableSessionsResponse,
  type ImportSessionsRequest,
  type ListSessionsFlatResponse,
  type ListSessionsGroupedResponse,
  type ListSessionsQuery,
  type SessionIdProjection,
  type SessionsArchivedFilter,
  type SessionsSort,
  type SessionsView,
} from '../protocol/rest-session';
import type { Session, SessionActivity, SessionGit } from '../protocol/session';
import {
  resolveSessionFacts,
  toWireSession,
  type SessionFacts,
  type SessionWorktreeFacts,
} from '../sessions/sessionWire';
import { loadWorkspaceVisibility } from '../sessions/workspaceVisibility';
import { KapError } from '../errors/kapError';
import { sessionWorktreeFacts } from '../worktrees/sessionWorktreeFacts';
import type { SessionWorktreeService } from '../worktrees/sessionWorktreeService';
import type { KapOperationContext } from './context';

const DEFAULT_PAGE_SIZE = 50;
const DEFAULT_GROUP_PAGE_SIZE = 5;
const GIT_DOMAIN_TTL_MS = 60_000;
const REMOTE_GIT_DOMAIN_TIMEOUT_MS = 3_000;
const GIT_DOMAIN_UNAVAILABLE: SessionGit = {};
const PAGE_TOKEN_VERSION = 1;

type BatchItemResult = BatchSessionsResponse['results'][number];

export type SessionsPage = ListSessionsFlatResponse | ListSessionsGroupedResponse;

type SessionsListOutcome =
  | { readonly ok: true; readonly data: SessionsPage }
  | { readonly ok: false; readonly code: ErrorCode; readonly message: string };

export interface SessionListOptions {
  /** The caller's client kind; sessions hidden from it are left out. */
  readonly clientKind?: VisibilityClientKind;
}

function asArray<T>(value: T | T[] | undefined): T[] | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value : [value];
}

interface NormalizedQuery {
  readonly workspaceFilter?: readonly string[];
  readonly busy?: boolean;
  readonly activities?: readonly SessionActivity[];
  readonly updatedAfter?: number;
  readonly updatedBefore?: number;
  readonly archived: SessionsArchivedFilter;
  readonly hasPrompt?: boolean;
  readonly text?: string;
  readonly view: SessionsView;
  readonly groupPageSize: number;
  readonly sort: SessionsSort;
  readonly includeGit: boolean;
  readonly pageSize: number;
  readonly projection: boolean;
}

class PageTokenMismatchError extends Error {}

export function mapSessionActivity(facts: SessionFacts): SessionActivity {
  if (facts.mainTurnActive) return 'turn';
  if (facts.busy) return 'background';
  return 'idle';
}

function matchesText(summary: SessionSummary, text: string): boolean {
  return (
    summary.id.toLowerCase() === text ||
    [summary.title, summary.lastPrompt].some((value) => value?.toLowerCase().includes(text) === true)
  );
}

function sortKeyOf(sort: SessionsSort): (summary: SessionSummary) => number {
  return sort === 'created_at_desc'
    ? (summary) => summary.createdAt
    : (summary) => summary.updatedAt;
}

function makeComparator(sort: SessionsSort): (a: SessionSummary, b: SessionSummary) => number {
  const keyOf = sortKeyOf(sort);
  const ascending = sort === 'updated_at_asc';
  return (a, b) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    if (ka !== kb) return ascending ? ka - kb : kb - ka;
    const order = a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    return ascending ? order : -order;
  };
}

function queryFingerprint(query: NormalizedQuery): string {
  const canonical = [
    query.workspaceFilter === undefined ? null : [...query.workspaceFilter].toSorted(),
    query.busy ?? null,
    query.activities === undefined ? null : [...query.activities].toSorted(),
    query.updatedAfter ?? null,
    query.updatedBefore ?? null,
    query.archived,
    query.hasPrompt ?? null,
    query.view,
    query.groupPageSize,
    query.sort,
    query.includeGit,
    query.pageSize,
    query.projection,
    query.text ?? null,
  ];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('base64url').slice(0, 16);
}

function encodePageToken(fingerprint: string, key: number, id: string): string {
  return Buffer.from(
    JSON.stringify({ v: PAGE_TOKEN_VERSION, f: fingerprint, k: [key, id] }),
  ).toString('base64url');
}

function decodePageToken(raw: string, fingerprint: string): readonly [number, string] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new PageTokenMismatchError(
      'page_token is corrupted; discard it and restart from the first page',
    );
  }
  const token = parsed as { v?: unknown; f?: unknown; k?: unknown };
  const key = Array.isArray(token.k) ? token.k : undefined;
  if (
    token.v !== PAGE_TOKEN_VERSION ||
    typeof token.f !== 'string' ||
    key === undefined ||
    key.length !== 2 ||
    typeof key[0] !== 'number' ||
    typeof key[1] !== 'string'
  ) {
    throw new PageTokenMismatchError(
      'page_token is malformed or from an incompatible version; discard it and restart from the first page',
    );
  }
  if (token.f !== fingerprint) {
    throw new PageTokenMismatchError(
      'page_token does not match the query conditions; discard it and restart from the first page',
    );
  }
  return [key[0], key[1]];
}

function mapPullRequest(pr: FsPullRequest | null): SessionGit['pull_request'] {
  if (pr === null) return undefined;
  return { number: pr.number, state: pr.state === 'draft' ? 'open' : pr.state, url: pr.url };
}

interface GitTarget {
  readonly key: string;
  readonly environmentId: string;
  readonly cwd: string;
}

function gitTarget(summary: SessionSummary, workspaceCwd: string): GitTarget | undefined {
  const environmentId = summary.environmentId ?? LOCAL_ENVIRONMENT_ID;
  const cwd = environmentId === LOCAL_ENVIRONMENT_ID ? workspaceCwd : summary.environmentCwd;
  if (cwd === undefined || cwd.length === 0) return undefined;
  return { key: environmentBindingId(environmentId, cwd), environmentId, cwd };
}

class GitDomainResolver {
  private readonly cache = new Map<string, { value: SessionGit; fetchedAt: number }>();
  private readonly inflight = new Map<string, Promise<SessionGit | undefined>>();

  constructor(private readonly core: Scope) {}

  async resolveAll(
    summaries: readonly SessionSummary[],
    cwdOf: (summary: SessionSummary) => string,
  ): Promise<ReadonlyMap<string, SessionGit>> {
    const targets = summaries.flatMap((summary) => {
      const target = gitTarget(summary, cwdOf(summary));
      return target === undefined ? [] : [{ sessionId: summary.id, target }];
    });
    const now = Date.now();
    const resolvedByKey = new Map<string, SessionGit>();
    const misses = new Map<string, GitTarget>();
    for (const { target } of targets) {
      const hit = this.cache.get(target.key);
      if (hit !== undefined && now - hit.fetchedAt < GIT_DOMAIN_TTL_MS) {
        resolvedByKey.set(target.key, hit.value);
      } else {
        misses.set(target.key, target);
      }
    }
    await Promise.all(
      [...misses].map(async ([key, target]) => {
        const value = await this.load(key, target);
        if (value !== undefined) resolvedByKey.set(key, value);
      }),
    );
    return new Map(
      targets.map(({ sessionId, target }) => [
        sessionId,
        resolvedByKey.get(target.key) ?? GIT_DOMAIN_UNAVAILABLE,
      ]),
    );
  }

  private async load(key: string, target: GitTarget): Promise<SessionGit | undefined> {
    let pending = this.inflight.get(key);
    if (pending === undefined) {
      const fetchedAt = Date.now();
      pending = this.fetch(target)
        .then((value) => {
          if (value !== undefined) this.cache.set(key, { value, fetchedAt });
          return value;
        })
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    if (target.environmentId === LOCAL_ENVIRONMENT_ID) return pending;
    return withTimeout(pending, REMOTE_GIT_DOMAIN_TIMEOUT_MS).catch(() => undefined);
  }

  private async fetch(target: GitTarget): Promise<SessionGit | undefined> {
    try {
      if (target.environmentId === LOCAL_ENVIRONMENT_ID) {
        return await readSessionGit(this.core.accessor.get(IGitService), target.cwd);
      }
      const environments = this.core.accessor.get(IEnvironmentService);
      const lease = environments.acquire({ environmentId: target.environmentId }, ['fs']);
      try {
        return await readSessionGit(
          new GitService(environments, lease.environment.fs!, target.environmentId),
          target.cwd,
        );
      } finally {
        lease.dispose();
      }
    } catch (error) {
      return error instanceof EnvironmentError ? undefined : GIT_DOMAIN_UNAVAILABLE;
    }
  }
}

async function readSessionGit(git: IGitService, cwd: string): Promise<SessionGit> {
  const branch = await git.currentBranch(cwd);
  if (branch === null) return GIT_DOMAIN_UNAVAILABLE;
  const { pullRequest } = await git.pullRequestLookup(cwd);
  return {
    branch: branch.length === 0 ? undefined : branch,
    pull_request: mapPullRequest(pullRequest),
  };
}

async function runBatchArchive(
  core: Scope,
  action: 'archive' | 'restore',
  rawIds: readonly string[],
): Promise<BatchSessionsResponse> {
  const archived = action === 'archive';
  const ids = [...new Set(rawIds)];
  const outcomes = await setSessionArchivedBatch(core.accessor, ids, archived);
  const results: BatchItemResult[] = outcomes.map((outcome) =>
    outcome.ok
      ? { id: outcome.id, ok: true }
      : {
          id: outcome.id,
          ok: false,
          error:
            outcome.reason === 'not_found'
              ? { code: ErrorCode.SESSION_NOT_FOUND, message: outcome.message }
              : { code: ErrorCode.INTERNAL_ERROR, message: outcome.message },
        },
  );
  await core.accessor.get(ISessionIndexMirror).drain();
  const succeeded = results.filter((result) => result.ok).length;
  return { results, succeeded, failed: results.length - succeeded };
}

async function listSessionsHere(
  core: Scope,
  worktrees: SessionWorktreeFacts | undefined,
  gitResolver: GitDomainResolver,
  raw: Omit<ListSessionsQuery, 'hosts'>,
  clientKind: VisibilityClientKind | undefined,
): Promise<SessionsListOutcome> {
      const text = raw.query?.trim().toLowerCase();
      const query: NormalizedQuery = {
        workspaceFilter: asArray(raw.workspace_id),
        busy: raw.busy,
        activities: asArray(raw.activity),
        updatedAfter: raw.updated_after === undefined ? undefined : Date.parse(raw.updated_after),
        updatedBefore: raw.updated_before === undefined ? undefined : Date.parse(raw.updated_before),
        archived: raw.archived ?? (raw.archived_only === true ? 'true' : raw.include_archive === true ? 'all' : 'false'),
        hasPrompt: raw.exclude_empty === true ? true : raw.has_prompt,
        text: text === '' ? undefined : text,
        view: raw.view ?? 'flat',
        groupPageSize: raw.group_page_size ?? DEFAULT_GROUP_PAGE_SIZE,
        sort: raw.sort ?? 'updated_at_desc',
        includeGit: parseSessionIncludeDomains(raw.include).includes('git'),
        pageSize: raw.page_size ?? DEFAULT_PAGE_SIZE,
        projection: parseSessionFields(raw.fields).length > 0,
      };

      const fingerprint = queryFingerprint(query);
      let cursor: readonly [number, string] | undefined;
      if (raw.page_token !== undefined) {
        try {
          cursor = decodePageToken(raw.page_token, fingerprint);
        } catch (error) {
          if (error instanceof PageTokenMismatchError) {
            return { ok: false, code: ErrorCode.PAGE_TOKEN_MISMATCH, message: error.message };
          }
          throw error;
        }
      }

      let workspaceIds: string[] | undefined;
      if (query.workspaceFilter !== undefined) {
        const aliases = core.accessor.get(IProjectAliases);
        const sets = await Promise.all(
          query.workspaceFilter.map((id) => aliases.resolveAliasIds(id)),
        );
        workspaceIds = [...new Set(sets.flat())];
      }

      const { roots, registeredWorkspaceIds, visibleWorkspaceIds } =
        await loadWorkspaceVisibility(core, clientKind);
      const index = core.accessor.get(ISessionIndex);
      const page = await index.listRecent({
        projectIds:
          workspaceIds === undefined
            ? [...visibleWorkspaceIds]
            : workspaceIds.filter((id) => visibleWorkspaceIds.has(id)),
        includeArchived: query.archived !== 'false',
        visibility: clientKind,
      });

      const factsById = new Map<string, SessionFacts>();
      const factsOf = (id: string): SessionFacts => {
        let facts = factsById.get(id);
        if (facts === undefined) {
          facts = resolveSessionFacts(core, id);
          factsById.set(id, facts);
        }
        return facts;
      };

      const cwdOf = (summary: SessionSummary): string | undefined => {
        const candidate = sessionWorkDir(summary, roots.get(summary.projectId));
        return candidate !== undefined && candidate.length > 0 ? candidate : undefined;
      };

      const filtered = page.items.filter((summary) => {
        if (cwdOf(summary) === undefined) return false;
        if (query.archived === 'true' && !summary.archived) return false;
        if (
          query.hasPrompt !== undefined &&
          ((summary.lastPrompt ?? '').length > 0) !== query.hasPrompt
        ) {
          return false;
        }
        if (query.text !== undefined && !matchesText(summary, query.text)) return false;
        if (query.updatedAfter !== undefined && summary.updatedAt < query.updatedAfter) {
          return false;
        }
        if (query.updatedBefore !== undefined && summary.updatedAt > query.updatedBefore) {
          return false;
        }
        if (query.busy !== undefined && factsOf(summary.id).busy !== query.busy) {
          return false;
        }
        if (
          query.activities !== undefined &&
          !query.activities.includes(mapSessionActivity(factsOf(summary.id)))
        ) {
          return false;
        }
        return true;
      });

      const comparator = makeComparator(query.sort);
      const sorted = filtered.toSorted(comparator);
      const keyOf = sortKeyOf(query.sort);
      const ascending = query.sort === 'updated_at_asc';
      const requiredCwdOf = (summary: SessionSummary): string => cwdOf(summary)!;

      const buildItems = async (summaries: readonly SessionSummary[]): Promise<Session[]> => {
        await worktrees?.refreshFacts(summaries);
        let gitBySession: ReadonlyMap<string, SessionGit> | undefined;
        if (query.includeGit) {
          gitBySession = await gitResolver.resolveAll(summaries, requiredCwdOf);
        }
        return summaries.map((summary) =>
          toWireSession(
            { ...summary, workspaceRoot: roots.get(summary.projectId) },
            requiredCwdOf(summary),
            factsOf(summary.id),
            gitBySession === undefined
              ? undefined
              : (gitBySession.get(summary.id) ?? GIT_DOMAIN_UNAVAILABLE),
            worktrees?.wire(summary.custom),
          ),
        );
      };

      const projectIds = (summaries: readonly SessionSummary[]): SessionIdProjection[] =>
        summaries.map((summary) => ({ id: summary.id, archived: summary.archived }));

      if (query.view === 'by_workspace') {
        interface SessionGroup {
          readonly workspaceId: string;
          readonly rep: SessionSummary;
          readonly items: SessionSummary[];
        }
        const aliasService = core.accessor.get(IProjectAliases);
        const canonicalById = new Map<string, string>();
        const canonicalIdOf = async (workspaceId: string): Promise<string> => {
          let canonical = canonicalById.get(workspaceId);
          if (canonical === undefined) {
            const set = await aliasService.resolveAliasIds(workspaceId);
            const sortedSet = set.toSorted();
            canonical =
              sortedSet.length === 0
                ? workspaceId
                : (sortedSet.find((candidate) => registeredWorkspaceIds.has(candidate)) ??
                  (sortedSet[0] as string));
            for (const id of set) canonicalById.set(id, canonical);
          }
          return canonical;
        };
        const byWorkspace = new Map<string, SessionGroup>();
        for (const summary of sorted) {
          const groupId = await canonicalIdOf(summary.projectId);
          const group = byWorkspace.get(groupId);
          if (group === undefined) {
            byWorkspace.set(groupId, {
              workspaceId: groupId,
              rep: summary,
              items: [summary],
            });
          } else {
            group.items.push(summary);
          }
        }
        const groupList = [...byWorkspace.values()];
        const groupComparator = (a: SessionGroup, b: SessionGroup): number => {
          const ka = keyOf(a.rep);
          const kb = keyOf(b.rep);
          if (ka !== kb) return ascending ? ka - kb : kb - ka;
          return a.workspaceId < b.workspaceId ? -1 : a.workspaceId > b.workspaceId ? 1 : 0;
        };
        groupList.sort(groupComparator);

        let start = 0;
        if (raw.page !== undefined) {
          start = (raw.page - 1) * query.pageSize;
        } else if (cursor !== undefined) {
          const [cursorKey, cursorId] = cursor;
          const cursorGroup: SessionGroup = {
            workspaceId: cursorId,
            rep: { id: cursorId, updatedAt: cursorKey, createdAt: cursorKey } as SessionSummary,
            items: [],
          };
          start = groupList.findIndex((group) => groupComparator(group, cursorGroup) > 0);
          if (start === -1) start = groupList.length;
        }

        const windowGroups = groupList.slice(start, start + query.pageSize);
        const hasMore = start + query.pageSize < groupList.length;
        const lastGroup = windowGroups.at(-1);
        const nextPageToken =
          raw.page === undefined && hasMore && lastGroup !== undefined
            ? encodePageToken(fingerprint, keyOf(lastGroup.rep), lastGroup.workspaceId)
            : undefined;

        const groups = await Promise.all(
          windowGroups.map(async (group) => {
            const served = group.items.slice(0, query.groupPageSize);
            return {
              workspace_id: group.workspaceId,
              sessions: query.projection ? projectIds(served) : await buildItems(served),
              total: group.items.length,
            };
          }),
        );

        return {
          ok: true,
          data: { groups, total: groupList.length, has_more: hasMore, next_page_token: nextPageToken },
        };
      }

      let window: SessionSummary[];
      let hasMore: boolean;
      const usesIdCursor = raw.before_id !== undefined || raw.after_id !== undefined;

      if (raw.before_id !== undefined) {
        const anchor = await index.get(raw.before_id);
        if (anchor === undefined) {
          window = [];
          hasMore = false;
        } else {
          const start = sorted.findIndex((item) => comparator(item, anchor) > 0);
          if (start === -1) {
            window = [];
            hasMore = false;
          } else {
            window = sorted.slice(start, start + query.pageSize);
            hasMore = start + query.pageSize < sorted.length;
          }
        }
      } else if (raw.after_id !== undefined) {
        const anchor = await index.get(raw.after_id);
        if (anchor === undefined) {
          window = [];
          hasMore = false;
        } else {
          const end = sorted.findIndex((item) => comparator(item, anchor) >= 0);
          const candidates = end === -1 ? sorted : sorted.slice(0, end);
          window = candidates.slice(0, query.pageSize);
          hasMore = candidates.length > query.pageSize;
        }
      } else {
        let start = 0;
        if (raw.page !== undefined) {
          start = (raw.page - 1) * query.pageSize;
        } else if (cursor !== undefined) {
          const [cursorKey, cursorId] = cursor;
          const cursorItem = {
            id: cursorId,
            updatedAt: cursorKey,
            createdAt: cursorKey,
          } as SessionSummary;
          start = sorted.findIndex((item) => comparator(item, cursorItem) > 0);
          if (start === -1) start = sorted.length;
        }
        window = sorted.slice(start, start + query.pageSize);
        hasMore = start + query.pageSize < sorted.length;
      }

      const lastServed = window.at(-1);
      const nextPageToken =
        raw.page === undefined && !usesIdCursor && hasMore && lastServed !== undefined
          ? encodePageToken(fingerprint, keyOf(lastServed), lastServed.id)
          : undefined;

      const items = query.projection ? projectIds(window) : await buildItems(window);

      return {
        ok: true,
        data: {
          items,
          total: sorted.length,
          has_more: hasMore,
          next_page_token: nextPageToken,
        },
      };
}


const gitResolvers = new WeakMap<Scope, GitDomainResolver>();

function gitResolverOf(core: Scope): GitDomainResolver {
  let resolver = gitResolvers.get(core);
  if (resolver === undefined) {
    resolver = new GitDomainResolver(core);
    gitResolvers.set(core, resolver);
  }
  return resolver;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`call timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  }) as Promise<T>;
}

/** Fails with PAGE_TOKEN_MISMATCH when the page token does not belong to this query. */
export async function listSessions(
  { core, worktrees }: Pick<KapOperationContext, 'core'> & {
    readonly worktrees?: Pick<SessionWorktreeService, 'refreshFacts'>;
  },
  query: Omit<ListSessionsQuery, 'hosts'>,
  options: SessionListOptions = {},
): Promise<SessionsPage> {
  const outcome = await listSessionsHere(core, sessionWorktreeFacts(worktrees), gitResolverOf(core), query, options.clientKind);
  if (!outcome.ok) throw new KapError(outcome.code, outcome.message);
  return outcome.data;
}

/** Fails with PAGE_TOKEN_MISMATCH when the cursor is not a valid one. */
export async function listImportableSessions(
  { core }: KapOperationContext,
  query: ImportableSessionsQuery,
): Promise<ImportableSessionsResponse> {
  const index = core.accessor.get(ISessionIndex);
  try {
    const page = await index.listByDirectory({
      includeArchived: true,
      clientKinds: asArray(query.client_kinds) ?? IMPORTABLE_CLIENT_KINDS,
      target: query.target,
      limit: query.limit ?? 50,
      ...(query.q === undefined ? {} : { text: query.q }),
      ...(query.session_id === undefined ? {} : { sessionId: query.session_id }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    });
    const groups = page.groups.map((group) => ({
      key: group.key,
      cwd: group.cwd,
      workspace_id: group.projectId,
      total: group.total,
      items: group.items.map((summary) => ({
        id: summary.id,
        title: summary.title,
        client_kind: summary.clientKind,
        workspace_id: summary.projectId,
        cwd: group.cwd,
        updated_at: new Date(summary.updatedAt).toISOString(),
        archived: summary.archived,
      })),
    }));
    return {
      total: page.total,
      groups,
      ...(page.nextCursor === undefined ? {} : { next_cursor: page.nextCursor }),
    } as ImportableSessionsResponse;
  } catch (error) {
    if (error instanceof InvalidGroupCursorError) {
      throw new KapError(
        ErrorCode.PAGE_TOKEN_MISMATCH,
        'cursor is invalid; discard it and restart from the first page',
      );
    }
    throw error;
  }
}

export async function importSessions(
  { core }: KapOperationContext,
  body: ImportSessionsRequest,
): Promise<BatchSessionsResponse> {
  const ids = [...new Set(body.ids)];
  const outcomes = await importSessionsBatch(core.accessor, ids, body.target);
  await core.accessor.get(ISessionIndexMirror).drain();
  const results: BatchItemResult[] = outcomes.map((outcome) => {
    if (outcome.ok) {
      core.accessor
        .get(IEventService)
        .publish(new SessionMetaUpdated({ payload: { agentId: 'main', sessionId: outcome.id, patch: {} } }));
      return { id: outcome.id, ok: true };
    }
    return {
      id: outcome.id,
      ok: false,
      error: {
        code: outcome.reason === 'not_found' ? ErrorCode.SESSION_NOT_FOUND : ErrorCode.INTERNAL_ERROR,
        message: outcome.message,
      },
    };
  });
  const succeeded = results.filter((result) => result.ok).length;
  return { results, succeeded, failed: results.length - succeeded };
}

export function archiveSessions(
  { core }: KapOperationContext,
  body: BatchSessionsRequest,
): Promise<BatchSessionsResponse> {
  return runBatchArchive(core, 'archive', body.ids);
}

export function restoreSessions(
  { core }: KapOperationContext,
  body: BatchSessionsRequest,
): Promise<BatchSessionsResponse> {
  return runBatchArchive(core, 'restore', body.ids);
}
