import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdir, rm, rmdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import {
  IBootstrapService,
  IConfigService,
  ILogService,
  IModelCatalog,
  IModelService,
  IProjectService,
  IProviderService,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import {
  importedSessionDir,
  isSessionImported,
  writeImportedSession,
} from '@moonshot-ai/migration-legacy';
import {
  convertSession,
  DEFAULT_IMPORT_RATIO,
  findSessions,
  type SessionCandidate,
} from '@moonshot-ai/session-import';

import { okEnvelope } from '../envelope';
import { defineRoute } from '../middleware/defineRoute';
import { detailsSchema } from '../protocol/common';
import { ErrorCode } from '../protocol/error-codes';
import {
  listImportCandidatesResponseSchema,
  runImportSessionsRequestSchema,
  runImportSessionsResponseSchema,
} from '../protocol/rest-session';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SCAN_DAYS = 30;
const IMPORT_BATCH_LIMIT = 100;
const FALLBACK_CONTEXT_WINDOW = 131_072;
const COMPACTION_TRIGGER_RATIO = 0.85;
const RESERVED_CONTEXT_SIZE = 50_000;
const CONTINUATION_MARGIN = 30_000;
const ESTIMATE_UNDERCOUNT = 1.25;
const MIN_IMPORT_BUDGET = 16_384;

interface SessionImportRouteHost {
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (req: { id: string }, reply: { send(payload: unknown): unknown }) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
}

interface IndexedCandidate extends SessionCandidate {
  readonly sessionId: string;
}

export function registerSessionImportRoutes(app: SessionImportRouteHost, core: Scope): void {
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions::import-candidates',
      success: { data: listImportCandidatesResponseSchema },
      errors: {},
      description: 'Scan local Claude Code and Codex histories for importable sessions',
      tags: ['sessions'],
      operationId: 'listImportSessionCandidates',
    },
    async (req, reply) => {
      const scan = await scanCandidates(core, DEFAULT_SCAN_DAYS);
      reply.send(
        okEnvelope(
          {
            candidates: scan.candidates.map((c) => ({
              session_id: c.sessionId,
              source: c.source,
              source_id: c.sourceId,
              path: c.path,
              cwd: c.cwd,
              modified_at: c.modifiedAt,
            })),
            already_imported: scan.alreadyImported,
            missing_folder: scan.missingFolder,
          },
          req.id,
        ),
      );
    },
  );
  app.get(
    listRoute.path,
    listRoute.options,
    listRoute.handler as Parameters<SessionImportRouteHost['get']>[2],
  );

  const importRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions::import',
      body: runImportSessionsRequestSchema,
      success: { data: runImportSessionsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
      },
      description: 'Import selected external sessions into Kimi Code',
      tags: ['sessions'],
      operationId: 'importSessions',
    },
    async (req, reply) => {
      const scan = await scanCandidates(core, req.body.days ?? DEFAULT_SCAN_DAYS);
      const requestedIds = req.body.session_ids;
      const selected =
        requestedIds === undefined
          ? scan.candidates
          : scan.candidates.filter((c) => requestedIds.includes(c.sessionId));
      const report = await executeImport(core, selected);
      reply.send(
        okEnvelope(
          {
            imported: report.imported,
            already_imported: scan.alreadyImported + report.alreadyImported,
            missing_folder: scan.missingFolder + report.missingFolder,
            in_use: report.inUse,
            empty: report.empty,
            unsupported: report.unsupported,
            failed: report.failed,
          },
          req.id,
        ),
      );
    },
  );
  app.post(
    importRoute.path,
    importRoute.options,
    importRoute.handler as Parameters<SessionImportRouteHost['post']>[2],
  );
}

function sourceHomes(core: Scope): { readonly claudeHome: string; readonly codexHome: string } {
  const bootstrap = core.accessor.get(IBootstrapService);
  const claudeEnv = bootstrap.getEnv('CLAUDE_CONFIG_DIR')?.trim();
  const codexEnv = bootstrap.getEnv('CODEX_HOME')?.trim();
  return {
    claudeHome: claudeEnv && claudeEnv.length > 0 ? claudeEnv : join(bootstrap.osHomeDir, '.claude'),
    codexHome: codexEnv && codexEnv.length > 0 ? codexEnv : join(bootstrap.osHomeDir, '.codex'),
  };
}

function importedSessionId(session: SessionCandidate): string {
  if (/^[\w-]{1,80}$/.test(session.sourceId)) return `ses_${session.sourceId}`;
  const hash = createHash('sha256')
    .update(`${session.source}:${session.sourceId}`)
    .digest('hex')
    .slice(0, 32);
  return `ses_${hash}`;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

async function scanCandidates(core: Scope, days: number): Promise<{
  readonly candidates: readonly IndexedCandidate[];
  readonly alreadyImported: number;
  readonly missingFolder: number;
}> {
  const bootstrap = core.accessor.get(IBootstrapService);
  const homes = sourceHomes(core);
  const since = Date.now() - days * DAY_MS;
  const found = await findSessions({
    claudeHome: homes.claudeHome,
    codexHome: homes.codexHome,
    since,
  });
  const candidates: IndexedCandidate[] = [];
  let alreadyImported = 0;
  let missingFolder = 0;
  for (const session of found) {
    const sessionId = importedSessionId(session);
    if (await isSessionImported(bootstrap.homeDir, sessionId)) {
      alreadyImported += 1;
    } else if (!isDirectory(session.cwd)) {
      missingFolder += 1;
    } else {
      candidates.push({ ...session, sessionId });
    }
  }
  return { candidates, alreadyImported, missingFolder };
}

async function resolveImportBudget(core: Scope): Promise<{
  readonly contextWindow: number;
  readonly tokenBudget: number;
}> {
  const models = core.accessor.get(IModelService);
  await Promise.all([
    models.ready,
    core.accessor.get(IProviderService).ready,
    core.accessor.get(IConfigService).ready,
  ]);
  const defaultModel = models.getDefaultModel();
  let contextWindow = FALLBACK_CONTEXT_WINDOW;
  if (defaultModel !== undefined && defaultModel !== '') {
    try {
      const caps = core.accessor.get(IModelCatalog).get(defaultModel).capabilities;
      const limit = Math.min(
        caps.max_input_tokens ?? Infinity,
        caps.max_context_tokens ?? Infinity,
      );
      if (Number.isFinite(limit) && limit > 0) contextWindow = limit;
    } catch (error) {
      core.accessor.get(ILogService).warn(
        'session import could not read the default model capabilities; falling back to the default context window',
        { error, model: defaultModel, contextWindow: FALLBACK_CONTEXT_WINDOW },
      );
    }
  }
  const threshold = Math.min(
    contextWindow * COMPACTION_TRIGGER_RATIO,
    contextWindow > RESERVED_CONTEXT_SIZE ? contextWindow - RESERVED_CONTEXT_SIZE : contextWindow,
  );
  const allowance = Math.max(MIN_IMPORT_BUDGET, (threshold - CONTINUATION_MARGIN) / ESTIMATE_UNDERCOUNT);
  return {
    contextWindow,
    tokenBudget: Math.floor(Math.min(contextWindow * DEFAULT_IMPORT_RATIO, allowance)),
  };
}

async function discardImportDir(sessionDir: string): Promise<void> {
  await rm(sessionDir, { recursive: true, force: true });
  await rmdir(dirname(sessionDir)).catch(() => {});
}

async function executeImport(
  core: Scope,
  candidates: readonly IndexedCandidate[],
): Promise<{
  readonly imported: string[];
  readonly alreadyImported: number;
  readonly missingFolder: number;
  readonly inUse: number;
  readonly empty: number;
  readonly unsupported: number;
  readonly failed: { path: string; message: string }[];
}> {
  const bootstrap = core.accessor.get(IBootstrapService);
  const projects = core.accessor.get(IProjectService);
  const budget = await resolveImportBudget(core);
  const imported: string[] = [];
  let alreadyImported = 0;
  let missingFolder = 0;
  let inUse = 0;
  let empty = 0;
  let unsupported = 0;
  const failed: { path: string; message: string }[] = [];

  for (const candidate of candidates.slice(0, IMPORT_BATCH_LIMIT)) {
    if (!isDirectory(candidate.cwd)) {
      missingFolder += 1;
      continue;
    }
    if (await isSessionImported(bootstrap.homeDir, candidate.sessionId)) {
      alreadyImported += 1;
      continue;
    }
    let sessionDir: string | undefined;
    try {
      const workDir = resolve(candidate.cwd);
      const project = await projects.resolveImplicit(workDir);
      const projectRoot = resolve(project.root);
      const environmentCwd = workDir === projectRoot ? undefined : workDir;
      sessionDir = importedSessionDir(bootstrap.homeDir, project.id, candidate.sessionId);
      await rm(sessionDir, { recursive: true, force: true });
      const attachmentDirectory = join(sessionDir, 'attachments');
      await mkdir(attachmentDirectory, { recursive: true, mode: 0o700 });
      const result = await convertSession({
        source: candidate.source,
        sourcePath: candidate.path,
        attachmentDirectory,
        contextWindow: budget.contextWindow,
        tokenBudget: budget.tokenBudget,
        subagentPaths: candidate.subagentPaths,
        stateDatabasePath: candidate.stateDatabasePath,
      });
      if (result.status === 'unreliable') {
        await discardImportDir(sessionDir);
        if (result.error.code === 'SOURCE_CHANGED') inUse += 1;
        else if (result.error.code === 'EMPTY_SOURCE_HISTORY') empty += 1;
        else if (result.error.code === 'UNSUPPORTED_HISTORY_BASE') unsupported += 1;
        else failed.push({ path: candidate.path, message: result.error.message });
        continue;
      }
      await writeImportedSession({
        targetHome: bootstrap.homeDir,
        projectId: project.id,
        projectRoot,
        sessionId: candidate.sessionId,
        workDir,
        environmentCwd,
        title: result.title ?? 'Imported session',
        lastPrompt: result.lastPrompt ?? '',
        updatedAtMs: Math.round(candidate.modifiedAt),
        messages: result.messages,
        custom: {
          imported_from: candidate.source,
          imported_source_id: candidate.sourceId,
          imported_source_path: candidate.path,
          imported_at: new Date().toISOString(),
        },
      });
      imported.push(candidate.sessionId);
    } catch (error) {
      if (sessionDir !== undefined) await discardImportDir(sessionDir);
      failed.push({
        path: candidate.path,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { imported, alreadyImported, missingFolder, inUse, empty, unsupported, failed };
}
