import { realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { Readable } from 'node:stream';

import {
  ErrorCodes,
  IHostFileSystem,
  IEnvironmentService,
  IProjectStoreService,
  ISessionContext,
  ISessionProjectService,
  ISessionThreadsService,
  ISessionWorkdir,
  MAIN_AGENT_ID,
  IProjectFsService,
  IProjectService,
  getLiveSessionById,
  resumeSessionById,
  isError2,
  Error2,
  LOCAL_ENVIRONMENT_ID,
  ProjectFsService,
  ProjectGitService,
  ITelemetryService,
  type Scope,
  type Project,
} from '@moonshot-ai/agent-core-v2';
import type { ISessionScopeHandle } from '@moonshot-ai/agent-core-v2/_base/di/scope';
import { Event } from '@moonshot-ai/agent-core-v2/_base/event';
import { IGitService } from '@moonshot-ai/agent-core-v2/app/git/git';
import { encodeWorkDirKey, sameDir } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { isNonDirectory } from '@moonshot-ai/agent-core-v2/app/project/implicitProject';
import {
  fsDiffRequestSchema,
  fsGitStatusRequestSchema,
  fsGitStatusBatchRequestSchema,
  fsPullRequestRequestSchema,
  fsPullRequestBatchRequestSchema,
  fsGrepRequestSchema,
  fsListManyRequestSchema,
  fsListRequestSchema,
  fsListResponseSchema,
  fsMkdirRequestSchema,
  fsReadRequestSchema,
  fsSearchRequestSchema,
  fsSearchResponseSchema,
  fsStatManyRequestSchema,
  fsStatRequestSchema,
  fsSuggestRequestSchema,
  fsSuggestResponseSchema,
  type FsGitStatusBatchRequest,
  type FsGitStatusBatchResponse,
  type FsSuggestRequest,
} from '../protocol/project-fs';
import type { EnvironmentCapability, EnvironmentLease } from '@moonshot-ai/agent-core-v2/environment/environment';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import {
  launchDetached,
  openFileCommandFor,
  openInAppCommandFor,
  revealFileCommandFor,
} from '../lib/fileLaunch';
import { buildContentDisposition } from '../lib/contentDisposition';
import { parseRangeHeader, pickHeader } from '../lib/httpRange';
import { sendRawError } from '../lib/rawError';
import { requestLog } from '../lib/requestLog';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  fsOpenInRequestSchema,
  fsOpenRequestSchema,
  fsRevealRequestSchema,
} from '../protocol/rest-fs';
import { sendEnvironmentError } from '../lib/environmentError';
import {
  isPlainDirectory,
  isWithin,
  ProjectWorktreeOwners,
} from '../services/worktrees/projectWorktreeOwners';

interface FsPostReply {
  send(payload: unknown): unknown;
  hijack?(): FsPostReply;
  getHeader?(name: string): string | number | readonly string[] | undefined;
  raw?: {
    writeHead(status: number, headers: Record<string, string | number | readonly string[]>): unknown;
    write(chunk: string): boolean;
    end(): unknown;
    on(event: 'close', listener: () => void): unknown;
  };
}

interface FsRouteHost {
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: FsPostReply,
    ) => Promise<void> | void,
  ): unknown;
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; params: unknown; query: unknown; headers: Record<string, unknown> },
      reply: FsDownloadReply,
    ) => unknown,
  ): unknown;
}

interface FsDownloadReply {
  type(mime: string): FsDownloadReply;
  header(name: string, value: string | number): FsDownloadReply;
  code(status: number): FsDownloadReply;
  send(payload: unknown): unknown;
}

const sessionIdAndTailParamSchema = z.object({
  session_id: z.string().min(1),
  tail: z.string().min(1),
});

const fsDownloadQuerySchema = z.object({
  allow_external_symlinks: z.enum(['true', 'false']).optional(),
});

const workspaceFsListBodySchema = fsListRequestSchema
  .omit({ include_git_status: true })
  .extend({
    workspace: z.string().min(1),
  });

const workspaceFsSearchBodySchema = fsSearchRequestSchema.extend({
  workspace: z.string().min(1),
});

const workspaceFsSuggestBodySchema = fsSuggestRequestSchema.extend({
  workspace: z.string().min(1),
  stream: z.boolean().default(false),
});

const rootFsSuggestBodySchema = fsSuggestRequestSchema.extend({
  roots: z.array(z.string().min(1)).min(1).max(32),
  stream: z.boolean().default(false),
});

const detailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

const FS_ACTIONS = [
  'list',
  'read',
  'list_many',
  'stat',
  'stat_many',
  'mkdir',
  'search',
  'grep',
  'git_status',
  'git_status:batch',
  'pull_request',
  'pull_request:batch',
  'diff',
  'open',
  'open-in',
  'reveal',
] as const;
type FsAction = (typeof FS_ACTIONS)[number];
const FS_TAIL_PREFIX = 'fs:';

interface FsScope extends EnvironmentReadStreamSource {
  readonly fs: IProjectFsService;
  readonly environmentId: string;
  readonly lease: EnvironmentLease;
}

function acquireSessionFs(core: Scope, sessionId: string, required: readonly EnvironmentCapability[]): FsScope {
  const session = getLiveSessionById(core.accessor, sessionId);
  if (session === undefined) throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  const workdir = session.accessor.get(ISessionWorkdir);
  const lease = core.accessor.get(IEnvironmentService).acquire({ environmentId: workdir.environmentId }, required);
  return { fs: workdir.fs, hostFs: lease.environment.fs!, lease, environmentId: workdir.environmentId };
}

function acquireLocalRootedFs(
  core: Scope,
  workspaceId: string,
  roots: { readonly workDir: string; readonly additionalDirs: readonly string[] },
  required: readonly EnvironmentCapability[],
): FsScope {
  const environments = core.accessor.get(IEnvironmentService);
  const lease = environments.acquire({ environmentId: LOCAL_ENVIRONMENT_ID }, required);
  try {
    const hostFs = lease.environment.fs!;
    const context = { workspaceId, cwd: roots.workDir };
    const git = new ProjectGitService({ primary: roots.workDir }, { current: core.accessor.get(IGitService), onDidChange: Event.None as Event<void> });
    const fs = new ProjectFsService(context, { primary: roots.workDir, additionalDirs: roots.additionalDirs }, hostFs, environments, core.accessor.get(ITelemetryService), git);
    return { fs, hostFs, lease, environmentId: LOCAL_ENVIRONMENT_ID };
  } catch (error) {
    lease.dispose();
    throw error;
  }
}

interface ThreadFs {
  readonly root: string;
  readonly scope: FsScope;
}

type OpenThread = (agentId: string | undefined) => Promise<ThreadFs | undefined>;

async function threadWorktree(
  core: Scope,
  session: ISessionScopeHandle,
  agentId: string,
): Promise<string | undefined> {
  if (agentId === MAIN_AGENT_ID) return undefined;
  const thread = await session.accessor.get(ISessionThreadsService).get(agentId);
  if (thread === undefined) {
    throw new Error2(ErrorCodes.THREAD_NOT_FOUND, `thread ${agentId} does not exist`);
  }
  const { workspace } = thread;
  if (workspace?.kind !== 'worktree') return undefined;
  const owners = await ProjectWorktreeOwners.load(core.accessor.get(IProjectStoreService).projectsDir);
  const owner = await owners.recordAt(workspace.path);
  if (
    owner?.id !== session.accessor.get(ISessionProjectService).projectId ||
    owner?.worktree_id !== workspace.worktreeId ||
    owner.thread_id !== agentId ||
    !(await isPlainDirectory(workspace.path))
  ) {
    throw new Error2(ErrorCodes.FS_DIRECTORY_NOT_FOUND, `thread ${agentId} has no worktree at ${workspace.path}`);
  }
  return resolve(workspace.path);
}

async function acquireThreadFs(
  core: Scope,
  session: ISessionScopeHandle,
  agentId: string,
): Promise<ThreadFs | undefined> {
  const root = await threadWorktree(core, session, agentId);
  if (root === undefined) return undefined;
  const roots = { workDir: root, additionalDirs: [await realpath(root)] };
  const { workspaceId } = session.accessor.get(ISessionContext);
  return { root, scope: acquireLocalRootedFs(core, workspaceId, roots, ['fs', 'process']) };
}

async function rootedFs(
  sessionFs: IProjectFsService,
  thread: ThreadFs | undefined,
  root: string | undefined,
): Promise<IProjectFsService> {
  if (thread === undefined) return sessionFs;
  const inThread = root === undefined || !isAbsolute(root) || (await isWithin(thread.root, root));
  return inThread ? thread.scope.fs : sessionFs;
}

async function gitStatusBatch(
  sessionFs: IProjectFsService,
  thread: ThreadFs | undefined,
  request: FsGitStatusBatchRequest,
): Promise<FsGitStatusBatchResponse> {
  const rootsByFs = new Map<IProjectFsService, string[]>();
  for (const root of request.roots) {
    const fs = await rootedFs(sessionFs, thread, root);
    rootsByFs.set(fs, [...(rootsByFs.get(fs) ?? []), root]);
  }
  const parts = await Promise.all(
    [...rootsByFs].map(([fs, roots]) => fs.gitStatusBatch({ ...request, roots })),
  );
  const results = Object.create(null) as FsGitStatusBatchResponse['results'];
  const errors = Object.create(null) as FsGitStatusBatchResponse['errors'];
  for (const part of parts) {
    Object.assign(results, part.results);
    Object.assign(errors, part.errors);
  }
  return { results, errors };
}

async function resolveWorkspaceFs(
  core: Scope,
  ref: string,
  required: readonly EnvironmentCapability[],
): Promise<FsScope | undefined> {
  const workspaces = core.accessor.get(IProjectService);
  let ws: Pick<Project, 'id' | 'root' | 'additionalDirs'> | undefined = await workspaces.get(ref);
  if (ws === undefined) {
    if (!isAbsolute(ref) || (await isNonDirectory(core.accessor.get(IHostFileSystem), ref))) return undefined;
    ws = (await workspaces.list()).find((entry) => entry.kind === 'implicit' && sameDir(entry.root, ref)) ??
      { id: encodeWorkDirKey(ref), root: ref, additionalDirs: [] };
  }
  return acquireLocalRootedFs(core, ws.id, { workDir: ws.root, additionalDirs: ws.additionalDirs }, required);
}

async function sendSuggestStream(
  scope: FsScope,
  request: FsSuggestRequest,
  reply: FsPostReply,
  requestId: string,
): Promise<void> {
  if (reply.hijack === undefined || reply.raw === undefined) throw new Error('streaming replies are unavailable');
  reply.hijack();
  const raw = reply.raw;
  const corsHeaders: Record<string, string | number | readonly string[]> = {};
  for (const name of [
    'Access-Control-Allow-Origin',
    'Access-Control-Allow-Methods',
    'Access-Control-Allow-Headers',
    'Vary',
  ]) {
    const value = reply.getHeader?.(name);
    if (value !== undefined) corsHeaders[name] = value;
  }
  raw.writeHead(200, {
    ...corsHeaders,
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  const controller = new AbortController();
  let finished = false;
  let clientDisconnected = false;
  raw.on('close', () => {
    if (finished) return;
    clientDisconnected = true;
    controller.abort();
  });
  const write = (phase: string, data: unknown): void => {
    if (clientDisconnected) return;
    raw.write(`${JSON.stringify(okEnvelope({ phase, ...data as object }, requestId))}\n`);
  };
  try {
    if (scope.fs.suggestStream === undefined) {
      write('final', await scope.fs.suggest(request));
    } else {
      for await (const event of scope.fs.suggestStream(request, controller.signal)) {
        if (clientDisconnected) break;
        write(event.phase, event.response);
      }
    }
  } catch (error) {
    controller.abort();
    if (!clientDisconnected) {
      write('error', {
        error: {
          code: isError2(error) ? error.code : ErrorCode.INTERNAL_ERROR,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  } finally {
    finished = true;
    controller.abort();
    if (!clientDisconnected) raw.end();
  }
}

export function registerFsRoutes(app: FsRouteHost, core: Scope): void {
  const fsActionRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/{tail}',
      params: sessionIdAndTailParamSchema,
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.THREAD_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
        [ErrorCode.ENVIRONMENT_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_UNAVAILABLE]: {},
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.FS_IS_DIRECTORY]: {},
        [ErrorCode.FS_IS_BINARY]: {},
        [ErrorCode.FS_TOO_LARGE]: {},
        [ErrorCode.FS_TOO_MANY_RESULTS]: {},
        [ErrorCode.FS_PATH_ESCAPES_SESSION]: {},
        [ErrorCode.FS_GREP_TIMEOUT]: {},
        [ErrorCode.FS_GIT_UNAVAILABLE]: {},
        [ErrorCode.FS_DIRECTORY_NOT_FOUND]: {},
        [ErrorCode.FS_ALREADY_EXISTS]: {},
      },
      description:
        'Filesystem action dispatcher. Supported actions: list, read, list_many, stat, stat_many, mkdir, search, grep, git_status, git_status:batch, pull_request, pull_request:batch, diff, open, open-in, reveal. git_status, git_status:batch and diff accept agent_id, the id of a Project thread: their root then defaults to the worktree of that thread, which they may read in addition to the session folders.',
      tags: ['fs'],
      operationId: 'fsAction',
    },
    async (req, reply) => {
      const { session_id, tail } = req.params as { session_id: string; tail: string };

      if (!tail.startsWith(FS_TAIL_PREFIX)) {
        reply.send(
          errEnvelope(ErrorCode.VALIDATION_FAILED, `unsupported action: ${tail}`, req.id),
        );
        return;
      }

      const action = tail.slice(FS_TAIL_PREFIX.length);
      if (!(FS_ACTIONS as readonly string[]).includes(action)) {
        reply.send(
          errEnvelope(ErrorCode.VALIDATION_FAILED, `unsupported action: ${tail}`, req.id),
        );
        return;
      }
      const fsAction = action as FsAction;

      const session = await resumeSessionById(core.accessor, session_id);
      let environmentFs: FsScope | undefined;
      let thread: ThreadFs | undefined;
      try {
        const required: EnvironmentCapability[] = ['fs'];
        if (
          fsAction === 'search' ||
          fsAction === 'grep' ||
          fsAction === 'git_status' ||
          fsAction === 'git_status:batch' ||
          fsAction === 'pull_request' ||
          fsAction === 'pull_request:batch' ||
          fsAction === 'diff'
        ) {
          required.push('process');
        }
        environmentFs = session === undefined && fsAction === 'search'
          ? await resolveWorkspaceFs(core, session_id, required)
          : session === undefined
            ? undefined
            : acquireSessionFs(core, session_id, required);
        if (environmentFs === undefined) {
          reply.send(
            errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
          );
          return;
        }
        if ((fsAction === 'open' || fsAction === 'open-in' || fsAction === 'reveal') && environmentFs.environmentId !== LOCAL_ENVIRONMENT_ID) {
          throw new Error(`filesystem action ${fsAction} is unavailable on environment ${environmentFs.environmentId}`);
        }
        const openThread: OpenThread = async (agentId) => {
          if (session !== undefined && agentId !== undefined) thread = await acquireThreadFs(core, session, agentId);
          return thread;
        };
        switch (fsAction) {
          case 'list':
            await handleList(environmentFs.fs, req, reply);
            return;
          case 'read':
            await handleRead(environmentFs.fs, req, reply);
            return;
          case 'list_many':
            await handleListMany(environmentFs.fs, req, reply);
            return;
          case 'stat':
            await handleStat(environmentFs.fs, req, reply);
            return;
          case 'stat_many':
            await handleStatMany(environmentFs.fs, req, reply);
            return;
          case 'mkdir':
            await handleMkdir(environmentFs.fs, req, reply);
            return;
          case 'search':
            await handleSearch(environmentFs.fs, req, reply);
            return;
          case 'grep':
            await handleGrep(environmentFs.fs, req, reply);
            return;
          case 'git_status':
            await handleGitStatus(environmentFs.fs, openThread, req, reply);
            return;
          case 'git_status:batch':
            await handleGitStatusBatch(environmentFs.fs, openThread, req, reply);
            return;
          case 'pull_request':
            await handlePullRequest(environmentFs.fs, req, reply);
            return;
          case 'pull_request:batch':
            await handlePullRequestBatch(environmentFs.fs, req, reply);
            return;
          case 'diff':
            await handleDiff(environmentFs.fs, openThread, req, reply);
            return;
          case 'open':
            await handleOpen(environmentFs.fs, req, reply);
            return;
          case 'open-in':
            await handleOpenIn(environmentFs.fs, session_id, req, reply);
            return;
          case 'reveal':
            await handleReveal(environmentFs.fs, req, reply);
            return;
        }
      } catch (error) {
        sendMappedError(reply, req, error);
      } finally {
        thread?.scope.lease.dispose();
        environmentFs?.lease.dispose();
      }
    },
  );
  app.post(
    fsActionRoute.path,
    fsActionRoute.options,
    fsActionRoute.handler as unknown as Parameters<FsRouteHost['post']>[2],
  );

  const workspaceListRoute = defineRoute(
    {
      method: 'POST',
      path: '/workspace/fs::list',
      body: workspaceFsListBodySchema,
      success: { data: fsListResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.FS_PERMISSION_DENIED]: {},
        [ErrorCode.FS_PATH_ESCAPES_SESSION]: {},
        [ErrorCode.ENVIRONMENT_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_UNAVAILABLE]: {},
      },
      description:
        'List files and directories in a workspace without a session. `workspace` accepts a registered workspace id or an absolute directory, served in place without registering a workspace.',
      tags: ['fs'],
      operationId: 'workspaceFsList',
    },
    async (req, reply) => {
      const { workspace, ...listRequest } = req.body;
      let environmentFs: FsScope | undefined;
      try {
        environmentFs = await resolveWorkspaceFs(core, workspace, ['fs']);
        if (environmentFs === undefined) {
          reply.send(
            errEnvelope(
              ErrorCode.WORKSPACE_NOT_FOUND,
              `workspace ${workspace} does not exist`,
              req.id,
            ),
          );
          return;
        }
        const data = await environmentFs.fs.list({ ...listRequest, include_git_status: false });
        reply.send(okEnvelope(data, req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      } finally {
        environmentFs?.lease.dispose();
      }
    },
  );
  app.post(
    workspaceListRoute.path,
    workspaceListRoute.options,
    workspaceListRoute.handler as unknown as Parameters<FsRouteHost['post']>[2],
  );

  const workspaceSearchRoute = defineRoute(
    {
      method: 'POST',
      path: '/workspace/fs::search',
      body: workspaceFsSearchBodySchema,
      success: { data: fsSearchResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_UNAVAILABLE]: {},
        [ErrorCode.FS_TOO_MANY_RESULTS]: {},
      },
      description:
        'Search files in a workspace without a session. `workspace` accepts a registered workspace id or an absolute directory, served in place without registering a workspace.',
      tags: ['fs'],
      operationId: 'workspaceFsSearch',
    },
    async (req, reply) => {
      const { workspace, ...searchRequest } = req.body;
      let environmentFs: FsScope | undefined;
      try {
        environmentFs = await resolveWorkspaceFs(core, workspace, ['fs', 'process']);
        if (environmentFs === undefined) {
          reply.send(
            errEnvelope(
              ErrorCode.WORKSPACE_NOT_FOUND,
              `workspace ${workspace} does not exist`,
              req.id,
            ),
          );
          return;
        }
        const data = await environmentFs.fs.search(searchRequest);
        reply.send(okEnvelope(data, req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      } finally {
        environmentFs?.lease.dispose();
      }
    },
  );
  app.post(
    workspaceSearchRoute.path,
    workspaceSearchRoute.options,
    workspaceSearchRoute.handler as unknown as Parameters<FsRouteHost['post']>[2],
  );

  const workspaceSuggestRoute = defineRoute(
    {
      method: 'POST',
      path: '/workspace/fs::suggest',
      body: workspaceFsSuggestBodySchema,
      success: { data: fsSuggestResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_UNAVAILABLE]: {},
      },
      description:
        'Suggest file and directory completion candidates in a workspace without a session. `workspace` accepts a registered workspace id or an absolute directory, served in place without registering a workspace.',
      tags: ['fs'],
      operationId: 'workspaceFsSuggest',
    },
    async (req, reply) => {
      const { workspace, stream, ...suggestRequest } = req.body;
      let environmentFs: FsScope | undefined;
      try {
        environmentFs = await resolveWorkspaceFs(core, workspace, ['fs']);
        if (environmentFs === undefined) {
          reply.send(
            errEnvelope(
              ErrorCode.WORKSPACE_NOT_FOUND,
              `workspace ${workspace} does not exist`,
              req.id,
            ),
          );
          return;
        }
        if (stream) {
          await sendSuggestStream(environmentFs, suggestRequest, reply, req.id);
        } else {
          const data = await environmentFs.fs.suggest(suggestRequest);
          reply.send(okEnvelope(data, req.id));
        }
      } catch (error) {
        sendMappedError(reply, req, error);
      } finally {
        environmentFs?.lease.dispose();
      }
    },
  );
  app.post(
    workspaceSuggestRoute.path,
    workspaceSuggestRoute.options,
    workspaceSuggestRoute.handler as unknown as Parameters<FsRouteHost['post']>[2],
  );

  const rootSuggestRoute = defineRoute(
    {
      method: 'POST',
      path: '/fs::suggest',
      body: rootFsSuggestBodySchema,
      success: { data: fsSuggestResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_UNAVAILABLE]: {},
      },
      description:
        'Suggest file and directory completion candidates across one or more absolute root directories without a session or workspace. The first root is the primary root: its candidates are returned as relative paths, candidates under additional roots as absolute paths. Overlapping roots are deduplicated. No workspace registration or other side effects.',
      tags: ['fs'],
      operationId: 'fsSuggest',
    },
    async (req, reply) => {
      const { roots, stream, ...suggestRequest } = req.body;
      for (const root of roots) {
        if (!isAbsolute(root)) {
          reply.send(
            errEnvelope(ErrorCode.VALIDATION_FAILED, `root must be an absolute path: ${root}`, req.id),
          );
          return;
        }
      }
      const fsRoots = { workDir: roots[0]!, additionalDirs: roots.slice(1) };
      let environmentFs: FsScope | undefined;
      try {
        environmentFs = acquireLocalRootedFs(core, encodeWorkDirKey(fsRoots.workDir), fsRoots, ['fs']);
        for (const root of [fsRoots.workDir, ...fsRoots.additionalDirs]) {
          let stat;
          try {
            stat = await environmentFs.hostFs.stat(root);
          } catch {
            throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `root not found: ${root}`, {
              details: { path: root },
            });
          }
          if (!stat.isDirectory) {
            throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `root is not a directory: ${root}`, {
              details: { path: root },
            });
          }
        }
        if (stream) {
          await sendSuggestStream(environmentFs, suggestRequest, reply, req.id);
        } else {
          const data = await environmentFs.fs.suggest(suggestRequest);
          reply.send(okEnvelope(data, req.id));
        }
      } catch (error) {
        sendMappedError(reply, req, error);
      } finally {
        environmentFs?.lease.dispose();
      }
    },
  );
  app.post(
    rootSuggestRoute.path,
    rootSuggestRoute.options,
    rootSuggestRoute.handler as unknown as Parameters<FsRouteHost['post']>[2],
  );

  const downloadRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/fs/*',
      querystring: fsDownloadQuerySchema,
      rawResponse: {
        200: { type: 'string', format: 'binary' },
      },
      rawErrorStatus: true,
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
        [ErrorCode.ENVIRONMENT_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_UNAVAILABLE]: {},
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.FS_PATH_ESCAPES_SESSION]: {},
      },
      description: 'Download a file from the session workspace',
      tags: ['fs'],
      operationId: 'downloadFile',
    },
    async (req, reply) => {
      const { session_id } = req.params as { session_id: string };
      const wildcard = (req.params as Record<string, unknown>)['*'] as string;

      const DOWNLOAD_SUFFIX = ':download';
      if (!wildcard.endsWith(DOWNLOAD_SUFFIX)) {
        sendRawError(
          reply as FsDownloadReply,
          errEnvelope(ErrorCode.VALIDATION_FAILED, `unsupported action: ${wildcard}`, req.id),
        );
        return;
      }
      const relPath = wildcard.slice(0, -DOWNLOAD_SUFFIX.length);
      if (relPath.length === 0) {
        sendRawError(reply as FsDownloadReply, errEnvelope(ErrorCode.VALIDATION_FAILED, 'path is empty', req.id));
        return;
      }

      let session: Awaited<ReturnType<typeof resumeSessionById>>;
      try {
        session = await resumeSessionById(core.accessor, session_id);
      } catch (error) {
        sendMappedError(reply, req, error, true);
        return;
      }
      if (session === undefined) {
        sendRawError(
          reply as FsDownloadReply,
          errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`, req.id),
        );
        return;
      }

      let resolved: Awaited<ReturnType<IProjectFsService['resolveDownload']>>;
      let environmentFs: FsScope | undefined;
      try {
        environmentFs = acquireSessionFs(core, session_id, ['fs']);
        resolved = await environmentFs.fs.resolveDownload(
          relPath,
          req.query.allow_external_symlinks === 'true',
        );
      } catch (error) {
        environmentFs?.lease.dispose();
        sendMappedError(reply, req, error, true);
        return;
      }

      const r = reply as unknown as FsDownloadReply;
      const headers = req.headers;

      const ifNoneMatch = pickHeader(headers, 'if-none-match');
      if (ifNoneMatch !== undefined && ifNoneMatch === resolved.etag) {
        environmentFs.lease.dispose();
        r.code(304).header('etag', resolved.etag).send('');
        return;
      }

      r.header('etag', resolved.etag);
      r.header('last-modified', resolved.modifiedAt.toUTCString());
      const base = resolved.relative.split('/').at(-1) ?? resolved.relative;
      r.header('content-disposition', buildContentDisposition(base, resolved.mime, 'attachment'));
      r.type(resolved.mime);

      const rangeHeader = pickHeader(headers, 'range');
      const range = parseRangeHeader(rangeHeader, resolved.size);
      if (range !== null) {
        r.code(206)
          .header('content-length', String(range.length))
          .header('content-range', `bytes ${range.start}-${range.end}/${resolved.size}`);
        const stream = createEnvironmentReadStream(environmentFs, resolved.absolute, range.start, range.length);
        stream.on('error', (error: unknown) => {
          requestLog(req)?.warn(
            { session_id, path: relPath, err: error },
            'fs download stream error',
          );
          try {
            stream.destroy();
          } catch {
          }
        });
        return r.send(stream) as unknown as void;
      }

      r.code(200).header('content-length', String(resolved.size));
      const stream = createEnvironmentReadStream(environmentFs, resolved.absolute, 0, resolved.size);
      stream.on('error', (error: unknown) => {
        requestLog(req)?.warn(
          { session_id, path: relPath, err: error },
          'fs download stream error',
        );
        try {
          stream.destroy();
        } catch {
        }
      });
      return r.send(stream) as unknown as void;
    },
  );
  app.get(
    downloadRoute.path,
    downloadRoute.options,
    downloadRoute.handler as unknown as Parameters<FsRouteHost['get']>[2],
  );
}

export interface EnvironmentReadStreamSource {
  readonly hostFs: IHostFileSystem;
  readonly lease: Pick<EnvironmentLease, 'track' | 'dispose'>;
}

export function createEnvironmentReadStream(
  source: EnvironmentReadStreamSource,
  path: string,
  start: number,
  length: number,
): Readable {
  async function* chunks(): AsyncGenerator<Uint8Array> {
    let offset = start;
    let remaining = length;
    while (remaining > 0) {
      const chunk = await source.hostFs.readBytes(path, Math.min(64 * 1024, remaining), offset);
      if (chunk.byteLength === 0) break;
      offset += chunk.byteLength;
      remaining -= chunk.byteLength;
      yield chunk;
    }
  }
  const stream = Readable.from(chunks());
  const tracked = source.lease.track({ dispose: () => { stream.destroy(); } });
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    tracked.dispose();
    source.lease.dispose();
  };
  stream.once('end', release);
  stream.once('close', release);
  return stream;
}

type Req = { id: string; body: unknown };
type Reply = FsPostReply;

async function handleList(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsListRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const data = await fs.list(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handleRead(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsReadRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const data = await fs.read(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handleListMany(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsListManyRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const data = await fs.listMany(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handleStat(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsStatRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const data = await fs.stat(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handleStatMany(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsStatManyRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const data = await fs.statMany(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handleMkdir(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsMkdirRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const data = await fs.mkdir(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handleSearch(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsSearchRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const data = await fs.search(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handleGrep(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsGrepRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const data = await fs.grep(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handleGitStatus(
  fs: IProjectFsService,
  openThread: OpenThread,
  req: Req,
  reply: Reply,
): Promise<void> {
  const parsed = fsGitStatusRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const thread = await openThread(parsed.data.agent_id);
  const data = await (await rootedFs(fs, thread, parsed.data.root)).gitStatus(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handleGitStatusBatch(
  fs: IProjectFsService,
  openThread: OpenThread,
  req: Req,
  reply: Reply,
): Promise<void> {
  const parsed = fsGitStatusBatchRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const data = await gitStatusBatch(fs, await openThread(parsed.data.agent_id), parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handlePullRequestBatch(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsPullRequestBatchRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const data = await fs.pullRequestBatch(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handlePullRequest(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsPullRequestRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const lookup = await fs.pullRequestLookup(parsed.data);
  reply.send({
    ...okEnvelope(lookup.pullRequest, req.id),
    details: { pull_request_status: lookup.status, pull_request_error: lookup.error },
  });
}

async function handleDiff(
  fs: IProjectFsService,
  openThread: OpenThread,
  req: Req,
  reply: Reply,
): Promise<void> {
  const parsed = fsDiffRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const thread = await openThread(parsed.data.agent_id);
  const data = await (await rootedFs(fs, thread, parsed.data.root)).diff(parsed.data);
  reply.send(okEnvelope(data, req.id));
}

async function handleOpen(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsOpenRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const resolved = await fs.resolvePath(parsed.data.path);
  await launchDetached(openFileCommandFor(resolved.absolute, parsed.data.line));
  reply.send(okEnvelope({ opened: true as const }, req.id));
}

async function handleReveal(fs: IProjectFsService, req: Req, reply: Reply): Promise<void> {
  const parsed = fsRevealRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const resolved = await fs.resolvePath(parsed.data.path);
  await launchDetached(revealFileCommandFor(resolved.absolute));
  reply.send(okEnvelope({ revealed: true as const }, req.id));
}

async function handleOpenIn(fs: IProjectFsService, sessionId: string, req: Req, reply: Reply): Promise<void> {
  const parsed = fsOpenInRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    reply.send(buildValidationEnvelope(parsed.error.issues, req.id));
    return;
  }
  const body = parsed.data;
  const resolved = await fs.resolvePath(body.path);
  try {
    await launchDetached(
      openInAppCommandFor(body.app_id, resolved.absolute, {
        line: body.line,
        isDirectory: resolved.isDirectory,
      }),
    );
  } catch (error) {
    requestLog(req)?.warn(
      { session_id: sessionId, app_id: body.app_id, error },
      'fs open-in launch failed',
    );
    reply.send(
      errEnvelope(
        ErrorCode.INTERNAL_ERROR,
        `failed to open in ${body.app_id}: ${error instanceof Error ? error.message : String(error)}`,
        req.id,
      ),
    );
    return;
  }
  reply.send(okEnvelope({ opened: true as const }, req.id));
}

export function sendMappedError(reply: Reply, req: { id: string }, err: unknown, rawResponse = false): void {
  if (rawResponse) {
    const rawReply = reply as FsDownloadReply;
    reply = {
      send: (payload) => sendRawError(rawReply, payload as { code: ErrorCode }),
    };
  }
  const requestId = req.id;
  const log = requestLog(req);
  if (sendEnvironmentError(reply, requestId, err)) return;
  if (isError2(err)) {
    switch (err.code) {
      case ErrorCodes.FS_PATH_ESCAPES:
        reply.send(errEnvelope(ErrorCode.FS_PATH_ESCAPES_SESSION, err.message, requestId));
        return;
      case ErrorCodes.FS_PATH_NOT_FOUND:
        reply.send(errEnvelope(ErrorCode.FS_PATH_NOT_FOUND, err.message, requestId));
        return;
      case ErrorCodes.FS_IS_DIRECTORY:
        reply.send(errEnvelope(ErrorCode.FS_IS_DIRECTORY, err.message, requestId));
        return;
      case ErrorCodes.FS_ALREADY_EXISTS:
        reply.send(errEnvelope(ErrorCode.FS_ALREADY_EXISTS, err.message, requestId));
        return;
      case ErrorCodes.FS_IS_BINARY:
        reply.send(errEnvelope(ErrorCode.FS_IS_BINARY, err.message, requestId));
        return;
      case ErrorCodes.FS_TOO_LARGE:
        reply.send(errEnvelope(ErrorCode.FS_TOO_LARGE, err.message, requestId));
        return;
      case ErrorCodes.FS_TOO_MANY_RESULTS:
        reply.send(errEnvelope(ErrorCode.FS_TOO_MANY_RESULTS, err.message, requestId));
        return;
      case ErrorCodes.FS_GREP_TIMEOUT:
        reply.send(errEnvelope(ErrorCode.FS_GREP_TIMEOUT, err.message, requestId));
        return;
      case ErrorCodes.FS_GIT_UNAVAILABLE:
        reply.send(
          errEnvelope(
            ErrorCode.FS_GIT_UNAVAILABLE,
            err.message,
            requestId,
            err.details?.['reason'] === undefined ? undefined : { reason: err.details['reason'] },
          ),
        );
        return;
      case ErrorCodes.FS_DIRECTORY_NOT_FOUND:
        reply.send(errEnvelope(ErrorCode.FS_DIRECTORY_NOT_FOUND, err.message, requestId));
        return;
      case ErrorCodes.SESSION_NOT_FOUND:
        reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, err.message, requestId));
        return;
      case ErrorCodes.THREAD_NOT_FOUND:
        reply.send(errEnvelope(ErrorCode.THREAD_NOT_FOUND, err.message, requestId));
        return;
      case ErrorCodes.CONFIG_INVALID:
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, err.message, requestId, err.stack));
        return;
      case ErrorCodes.WIRE_VERSION_TOO_LOW:
        reply.send(
          errEnvelope(
            ErrorCode.WIRE_VERSION_TOO_LOW,
            err.message,
            requestId,
            err.details,
          ),
        );
        return;
      case ErrorCodes.OS_FS_NOT_FOUND:
      case ErrorCodes.OS_FS_NOT_DIRECTORY:
        reply.send(errEnvelope(ErrorCode.FS_PATH_NOT_FOUND, err.message, requestId));
        return;
      case ErrorCodes.OS_FS_IS_DIRECTORY:
        reply.send(errEnvelope(ErrorCode.FS_IS_DIRECTORY, err.message, requestId));
        return;
      case ErrorCodes.OS_FS_ALREADY_EXISTS:
        reply.send(errEnvelope(ErrorCode.FS_ALREADY_EXISTS, err.message, requestId));
        return;
      case ErrorCodes.OS_FS_PERMISSION_DENIED:
        reply.send(errEnvelope(ErrorCode.FS_PERMISSION_DENIED, err.message, requestId));
        return;
    }
  }
  log?.error({ err }, 'fs request failed');
  reply.send(
    errEnvelope(
      ErrorCode.INTERNAL_ERROR,
      err instanceof Error ? err.message : String(err),
      requestId,
    ),
  );
}

function buildValidationEnvelope(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  requestId: string,
): {
  code: number;
  msg: string;
  data: null;
  request_id: string;
  details: { path: string; message: string }[];
} {
  const details = issues.map((i) => ({
    path: i.path.map((p) => String(p)).join('.'),
    message: i.message,
  }));
  const first = details[0];
  const msg =
    first === undefined
      ? 'validation failed'
      : first.path === ''
        ? first.message
        : `${first.path}: ${first.message}`;
  return {
    code: ErrorCode.VALIDATION_FAILED,
    msg,
    data: null,
    request_id: requestId,
    details,
  };
}
