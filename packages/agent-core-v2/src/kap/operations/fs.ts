import { isAbsolute } from 'node:path';

import type { z } from 'zod';

import { encodeWorkDirKey } from '#/_base/utils/workdir-slug';
import { resumeSessionById } from '#/app/sessionManager/sessionLookup';
import { LOCAL_ENVIRONMENT_ID, type EnvironmentCapability } from '#/environment/environment';
import { Error2, ErrorCodes } from '#/errors';
import type {
  FsListResponse,
  FsSearchResponse,
  FsSuggestRequest,
  FsSuggestResponse,
  FsSuggestStreamEvent,
  IProjectFsService,
} from '#/project/projectFs/fs';

import { kapErrorFromFsError } from '../errors/fsErrors';
import { KapError } from '../errors/kapError';
import {
  launchDetached,
  openFileCommandFor,
  openInAppCommandFor,
  revealFileCommandFor,
  type LaunchCommand,
} from '../fs/fileLaunch';
import {
  acquireLocalRootedFs,
  acquireSessionFs,
  resolveWorkspaceFs,
  type FsScope,
} from '../fs/fsScope';
import { ErrorCode } from '../protocol/error-codes';
import {
  fsDiffRequestSchema,
  fsGitStatusBatchRequestSchema,
  fsGitStatusRequestSchema,
  fsGrepRequestSchema,
  fsListManyRequestSchema,
  fsListRequestSchema,
  fsMkdirRequestSchema,
  fsPullRequestBatchRequestSchema,
  fsPullRequestRequestSchema,
  fsReadRequestSchema,
  fsSearchRequestSchema,
  fsStatManyRequestSchema,
  fsStatRequestSchema,
  fsSuggestRequestSchema,
} from '../protocol/project-fs';
import { fsOpenInRequestSchema, fsOpenRequestSchema, fsRevealRequestSchema } from '../protocol/rest-fs';
import type { KapOperationContext } from './context';

type FsContext = Pick<KapOperationContext, 'core'>;

/** Every action a session's file service answers, as it appears after `fs:` in the request. */
export const FS_ACTIONS = [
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
export type FsAction = (typeof FS_ACTIONS)[number];

const FS_TAIL_PREFIX = 'fs:';

const PROCESS_ACTIONS: ReadonlySet<FsAction> = new Set([
  'search',
  'grep',
  'git_status',
  'git_status:batch',
  'pull_request',
  'pull_request:batch',
  'diff',
]);

const LAUNCH_ACTIONS: ReadonlySet<FsAction> = new Set(['open', 'open-in', 'reveal']);

/** What the host contributes to actions that start a program on the user's machine. */
export interface FsLaunchHost {
  /** Starts the program. Defaults to starting it detached from this process. */
  launch?(command: LaunchCommand): Promise<void>;
  /** Told when `open-in` could not start the chosen app, before the failure is reported. */
  onOpenInFailure?(failure: { readonly session_id: string; readonly app_id: string; readonly error: unknown }): void;
}

export interface FsActionResult {
  readonly data: unknown;
  /** Facts reported next to a successful result; only `pull_request` has any. */
  readonly details?: unknown;
}

export type PreparedFsAction = (body: unknown) => Promise<FsActionResult>;

interface ValidationIssue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

interface BodySchema<T> {
  safeParse(
    body: unknown,
  ): { readonly success: true; readonly data: T } | { readonly success: false; readonly error: { readonly issues: readonly ValidationIssue[] } };
}

function parseBody<T>(schema: BodySchema<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  const details = parsed.error.issues.map((issue) => ({
    path: issue.path.map((part) => String(part)).join('.'),
    message: issue.message,
  }));
  const first = details[0];
  const message =
    first === undefined
      ? 'validation failed'
      : first.path === ''
        ? first.message
        : `${first.path}: ${first.message}`;
  throw new KapError(ErrorCode.VALIDATION_FAILED, message, details);
}

async function asFsOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof KapError) throw error;
    throw kapErrorFromFsError(error) ?? error;
  }
}

interface ActionRun {
  readonly fs: IProjectFsService;
  readonly sessionId: string;
  readonly body: unknown;
  readonly host: FsLaunchHost;
}

const data = (value: unknown): FsActionResult => ({ data: value });

const ACTIONS: { readonly [A in FsAction]: (run: ActionRun) => Promise<FsActionResult> } = {
  list: async ({ fs, body }) => data(await fs.list(parseBody(fsListRequestSchema, body))),
  read: async ({ fs, body }) => data(await fs.read(parseBody(fsReadRequestSchema, body))),
  list_many: async ({ fs, body }) => data(await fs.listMany(parseBody(fsListManyRequestSchema, body))),
  stat: async ({ fs, body }) => data(await fs.stat(parseBody(fsStatRequestSchema, body))),
  stat_many: async ({ fs, body }) => data(await fs.statMany(parseBody(fsStatManyRequestSchema, body))),
  mkdir: async ({ fs, body }) => data(await fs.mkdir(parseBody(fsMkdirRequestSchema, body))),
  search: async ({ fs, body }) => data(await fs.search(parseBody(fsSearchRequestSchema, body))),
  grep: async ({ fs, body }) => data(await fs.grep(parseBody(fsGrepRequestSchema, body))),
  git_status: async ({ fs, body }) => data(await fs.gitStatus(parseBody(fsGitStatusRequestSchema, body))),
  'git_status:batch': async ({ fs, body }) =>
    data(await fs.gitStatusBatch(parseBody(fsGitStatusBatchRequestSchema, body))),
  pull_request: async ({ fs, body }) => {
    const lookup = await fs.pullRequestLookup(parseBody(fsPullRequestRequestSchema, body));
    return {
      data: lookup.pullRequest,
      details: { pull_request_status: lookup.status, pull_request_error: lookup.error },
    };
  },
  'pull_request:batch': async ({ fs, body }) =>
    data(await fs.pullRequestBatch(parseBody(fsPullRequestBatchRequestSchema, body))),
  diff: async ({ fs, body }) => data(await fs.diff(parseBody(fsDiffRequestSchema, body))),
  open: async ({ fs, body, host }) => {
    const request = parseBody(fsOpenRequestSchema, body);
    const resolved = await fs.resolvePath(request.path);
    await launch(host, openFileCommandFor(resolved.absolute, request.line));
    return data({ opened: true as const });
  },
  reveal: async ({ fs, body, host }) => {
    const request = parseBody(fsRevealRequestSchema, body);
    const resolved = await fs.resolvePath(request.path);
    await launch(host, revealFileCommandFor(resolved.absolute));
    return data({ revealed: true as const });
  },
  'open-in': async ({ fs, body, host, sessionId }) => {
    const request = parseBody(fsOpenInRequestSchema, body);
    const resolved = await fs.resolvePath(request.path);
    try {
      await launch(
        host,
        openInAppCommandFor(request.app_id, resolved.absolute, {
          line: request.line,
          isDirectory: resolved.isDirectory,
        }),
      );
    } catch (error) {
      host.onOpenInFailure?.({ session_id: sessionId, app_id: request.app_id, error });
      throw new KapError(
        ErrorCode.INTERNAL_ERROR,
        `failed to open in ${request.app_id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return data({ opened: true as const });
  },
};

function launch(host: FsLaunchHost, command: LaunchCommand): Promise<void> {
  return host.launch === undefined ? launchDetached(command) : host.launch(command);
}

function fsActionOf(tail: string): FsAction {
  const action = tail.startsWith(FS_TAIL_PREFIX) ? tail.slice(FS_TAIL_PREFIX.length) : undefined;
  if (action === undefined || !(FS_ACTIONS as readonly string[]).includes(action)) {
    throw new KapError(ErrorCode.VALIDATION_FAILED, `unsupported action: ${tail}`);
  }
  return action as FsAction;
}

/**
 * Checks the action name and brings the session back, then hands out the
 * action ready to run. The two steps are separate because they fail
 * differently: a session that cannot be brought back is not a file error, so
 * that failure leaves here as it is, while everything the returned function
 * throws is already a file-service failure in protocol terms.
 *
 * A `search` on something that is not a session falls back to searching it as
 * a workspace id or an absolute directory.
 */
export async function prepareSessionFsAction(
  { core }: FsContext,
  { session_id, tail }: { readonly session_id: string; readonly tail: string },
  host: FsLaunchHost = {},
): Promise<PreparedFsAction> {
  const action = fsActionOf(tail);
  const session = await resumeSessionById(core.accessor, session_id);
  return (body) =>
    asFsOperation(async () => {
      let scope: FsScope | undefined;
      try {
        const required: EnvironmentCapability[] = PROCESS_ACTIONS.has(action) ? ['fs', 'process'] : ['fs'];
        scope =
          session === undefined
            ? action === 'search'
              ? await resolveWorkspaceFs(core, session_id, required)
              : undefined
            : acquireSessionFs(core, session_id, required);
        if (scope === undefined) {
          throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`);
        }
        if (LAUNCH_ACTIONS.has(action) && scope.environmentId !== LOCAL_ENVIRONMENT_ID) {
          throw new Error(`filesystem action ${action} is unavailable on environment ${scope.environmentId}`);
        }
        return await ACTIONS[action]({ fs: scope.fs, sessionId: session_id, body, host });
      } finally {
        scope?.lease.dispose();
      }
    });
}

/** Runs one `fs:` action on a session's files. */
export async function runSessionFsAction(
  context: FsContext,
  params: { readonly session_id: string; readonly tail: string },
  body: unknown,
  host?: FsLaunchHost,
): Promise<FsActionResult> {
  return (await prepareSessionFsAction(context, params, host))(body);
}

export interface WorkspaceFsTarget {
  /** A registered workspace id, or an absolute directory served in place without registering it. */
  readonly workspace: string;
}

async function withWorkspaceFs<T>(
  { core }: FsContext,
  workspace: string,
  required: readonly EnvironmentCapability[],
  use: (scope: FsScope) => Promise<T>,
): Promise<T> {
  return asFsOperation(async () => {
    let scope: FsScope | undefined;
    try {
      scope = await resolveWorkspaceFs(core, workspace, required);
      if (scope === undefined) {
        throw new KapError(ErrorCode.WORKSPACE_NOT_FOUND, `workspace ${workspace} does not exist`);
      }
      return await use(scope);
    } finally {
      scope?.lease.dispose();
    }
  });
}

const workspaceFsListRequestSchema = fsListRequestSchema.omit({ include_git_status: true });

/** What to list. Everything but the workspace has the protocol's default. */
export type WorkspaceFsListRequest = WorkspaceFsTarget & z.input<typeof workspaceFsListRequestSchema>;
/** What to search for. Everything but the workspace and the query has the protocol's default. */
export type WorkspaceFsSearchRequest = WorkspaceFsTarget & z.input<typeof fsSearchRequestSchema>;
/** What to complete. Everything but the query has the protocol's default. */
export type FsSuggestInput = FsSuggestStreamOption & z.input<typeof fsSuggestRequestSchema>;

/** Lists files and directories of a workspace without a session. Git status is never included. */
export async function listWorkspaceFiles(
  context: FsContext,
  { workspace, ...input }: WorkspaceFsListRequest,
): Promise<FsListResponse> {
  const request = parseBody(workspaceFsListRequestSchema, input);
  return withWorkspaceFs(context, workspace, ['fs'], ({ fs }) => fs.list({ ...request, include_git_status: false }));
}

/** Searches the files of a workspace without a session. */
export async function searchWorkspaceFiles(
  context: FsContext,
  { workspace, ...input }: WorkspaceFsSearchRequest,
): Promise<FsSearchResponse> {
  const request = parseBody(fsSearchRequestSchema, input);
  return withWorkspaceFs(context, workspace, ['fs', 'process'], ({ fs }) => fs.search(request));
}

/**
 * Receives completion candidates as they are found. `open` starts the search;
 * aborting the signal stops it. The files stay available until the returned
 * promise settles.
 */
export type FsSuggestStreamSink = (
  open: (signal: AbortSignal) => AsyncIterable<FsSuggestStreamEvent>,
) => Promise<void>;

export interface FsSuggestStreamOption {
  /** Ask for candidates as they are found; honoured only when a sink is given. */
  readonly stream?: boolean;
}

async function suggestIn(
  { fs }: FsScope,
  stream: boolean | undefined,
  request: FsSuggestRequest,
  streamTo: FsSuggestStreamSink | undefined,
): Promise<FsSuggestResponse | undefined> {
  if (stream !== true || streamTo === undefined) return fs.suggest(request);
  await streamTo(async function* (signal) {
    if (fs.suggestStream === undefined) {
      yield { phase: 'final', response: await fs.suggest(request) };
    } else {
      yield* fs.suggestStream(request, signal);
    }
  });
  return undefined;
}

/**
 * Suggests file and directory completion candidates in a workspace without a
 * session. Resolves to the candidates, or to `undefined` once they have all
 * been handed to `streamTo`.
 */
export async function suggestWorkspaceFiles(
  context: FsContext,
  { workspace, stream, ...input }: WorkspaceFsTarget & FsSuggestInput,
  streamTo?: FsSuggestStreamSink,
): Promise<FsSuggestResponse | undefined> {
  const request = parseBody(fsSuggestRequestSchema, input);
  return withWorkspaceFs(context, workspace, ['fs'], (scope) => suggestIn(scope, stream, request, streamTo));
}

export interface FsSuggestRoots {
  /** Absolute directories. The first is the primary root: its candidates come back as relative paths. */
  readonly roots: readonly string[];
}

/**
 * Suggests completion candidates across absolute root directories, with no
 * session or workspace behind them. Resolves like `suggestWorkspaceFiles`.
 */
export async function suggestFilesInRoots(
  { core }: FsContext,
  { roots, stream, ...input }: FsSuggestRoots & FsSuggestInput,
  streamTo?: FsSuggestStreamSink,
): Promise<FsSuggestResponse | undefined> {
  const request = parseBody(fsSuggestRequestSchema, input);
  if (roots.length === 0) throw new KapError(ErrorCode.VALIDATION_FAILED, 'roots must not be empty');
  for (const root of roots) {
    if (!isAbsolute(root)) {
      throw new KapError(ErrorCode.VALIDATION_FAILED, `root must be an absolute path: ${root}`);
    }
  }
  const fsRoots = { workDir: roots[0]!, additionalDirs: roots.slice(1) };
  return asFsOperation(async () => {
    let scope: FsScope | undefined;
    try {
      scope = acquireLocalRootedFs(core, encodeWorkDirKey(fsRoots.workDir), fsRoots, ['fs']);
      for (const root of roots) {
        let stat;
        try {
          stat = await scope.hostFs.stat(root);
        } catch {
          throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `root not found: ${root}`, { details: { path: root } });
        }
        if (!stat.isDirectory) {
          throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `root is not a directory: ${root}`, {
            details: { path: root },
          });
        }
      }
      return await suggestIn(scope, stream, request, streamTo);
    } finally {
      scope?.lease.dispose();
    }
  });
}
