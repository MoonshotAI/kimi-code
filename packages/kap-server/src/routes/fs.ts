import { Readable } from 'node:stream';

import {
  acquireSessionFs,
  kapErrorFromFsError,
  listWorkspaceFiles,
  prepareSessionFsAction,
  resumeSessionById,
  searchWorkspaceFiles,
  suggestFilesInRoots,
  suggestWorkspaceFiles,
  isError2,
  type EnvironmentLease,
  type FsLaunchHost,
  type FsScope,
  type FsSuggestStreamSink,
  type IHostFileSystem,
  type IProjectFsService,
  type KapOperationContext,
  type PreparedFsAction,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import {
  fsListRequestSchema,
  fsListResponseSchema,
  fsSearchRequestSchema,
  fsSearchResponseSchema,
  fsSuggestRequestSchema,
  fsSuggestResponseSchema,
} from '../protocol/project-fs';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { launchDetached } from '../lib/fileLaunch';
import { buildContentDisposition } from '../lib/contentDisposition';
import { parseRangeHeader, pickHeader } from '../lib/httpRange';
import { replyWithKapError, replyWithOperation } from '../lib/kapOperation';
import { sendRawError } from '../lib/rawError';
import { requestLog } from '../lib/requestLog';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';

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

async function sendSuggestStream(
  open: Parameters<FsSuggestStreamSink>[0],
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
    for await (const event of open(controller.signal)) {
      if (clientDisconnected) break;
      write(event.phase, event.response);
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
  const context: KapOperationContext = { core };
  const fsActionRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/{tail}',
      params: sessionIdAndTailParamSchema,
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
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
        'Filesystem action dispatcher. Supported actions: list, read, list_many, stat, stat_many, mkdir, search, grep, git_status, git_status:batch, pull_request, pull_request:batch, diff, open, open-in, reveal.',
      tags: ['fs'],
      operationId: 'fsAction',
    },
    async (req, reply) => {
      const params = req.params as { session_id: string; tail: string };
      const host: FsLaunchHost = {
        launch: (command) => launchDetached(command),
        onOpenInFailure: ({ session_id, app_id, error }) => {
          requestLog(req)?.warn({ session_id, app_id, error }, 'fs open-in launch failed');
        },
      };
      let run: PreparedFsAction;
      try {
        run = await prepareSessionFsAction(context, params, host);
      } catch (error) {
        if (replyWithKapError(req, reply, error)) return;
        throw error;
      }
      try {
        const result = await run(req.body);
        const envelope = okEnvelope(result.data, req.id);
        reply.send(result.details === undefined ? envelope : { ...envelope, details: result.details });
      } catch (error) {
        if (!replyWithKapError(req, reply, error)) sendMappedError(reply, req, error);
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
      await replyWithOperation(req, reply, () => listWorkspaceFiles(context, req.body), (error) => {
        sendMappedError(reply, req, error);
      });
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
      await replyWithOperation(req, reply, () => searchWorkspaceFiles(context, req.body), (error) => {
        sendMappedError(reply, req, error);
      });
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
      await replyWithOperation(
        req,
        reply,
        () => suggestWorkspaceFiles(context, req.body, (open) => sendSuggestStream(open, reply, req.id)),
        (error) => {
          sendMappedError(reply, req, error);
        },
      );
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
      await replyWithOperation(
        req,
        reply,
        () => suggestFilesInRoots(context, req.body, (open) => sendSuggestStream(open, reply, req.id)),
        (error) => {
          sendMappedError(reply, req, error);
        },
      );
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

type Reply = FsPostReply;

export function sendMappedError(reply: Reply, req: { id: string }, err: unknown, rawResponse = false): void {
  if (rawResponse) {
    const rawReply = reply as FsDownloadReply;
    reply = {
      send: (payload) => sendRawError(rawReply, payload as { code: ErrorCode }),
    };
  }
  const requestId = req.id;
  const log = requestLog(req);
  const mapped = kapErrorFromFsError(err);
  if (mapped !== undefined) {
    reply.send(errEnvelope(mapped.code, mapped.message, requestId, mapped.details));
    return;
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
