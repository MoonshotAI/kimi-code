import { t } from '@moonshot-ai/kimi-i18n';
import { LockFile } from '@moonshot-ai/minidb';
import { dirname, join } from 'pathe';
import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { ILogService } from '#/_base/log/log';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { registerAgentToolService } from '#/agent/toolRegistry/toolContribution';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IFlagService } from '#/app/flag/flag';
import {
  detectType,
  extractTitle,
  legacyProjectIdFromCwd,
  memoryDir,
  parseAppliesTo,
  projectIdFromCwd,
  scopeDir,
  type MemoryScope,
} from '#/app/memory/memoryPaths';
import { IMemoryRepo } from '#/app/memory/memoryRepo';
import { IMemoryStore } from '#/app/memory/memoryStore';
import { ASSOCIATIVE_MEMORY_FLAG_ID } from '#/features/associativeMemory/flag';
import { GIT_MEMORY_FLAG_ID } from '#/features/gitMemory/flag';
import { IHostProcessService } from '#/os/interface/hostProcess';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolSideEffects,
  type AgentTool,
  type ToolExecution,
} from '#/tool/toolContract';

import DESCRIPTION from './memory.md?raw';

const MAX_REFERENCE_CANDIDATES = 8;
const MEMORY_LOCK_WAIT_MS = 2_000;
const MEMORY_LOCK_RETRY_MS = 100;
const GIT_COMMAND_TIMEOUT_MS = 30_000;

const MemoryActionSchema = z.enum(['search', 'read', 'write', 'list', 'delete', 'log', 'revert']);

export const MemoryToolInputSchema = z
  .object({
    action: MemoryActionSchema.describe('The memory operation to perform. Required.'),
    query: z.string().optional().describe('Search query (for `search` action).'),
    path: z
      .string()
      .optional()
      .describe(
        'Memory file path (for `read`, `write`, `delete`). Can include or omit `.md` extension. For `read`/`delete`, this is the full relative path (e.g. `global/auth.md`). For `write`, this is the filename within the chosen scope.',
      ),
    scope: z
      .enum(['global', 'project', 'session'])
      .optional()
      .describe(
        'Memory scope (for `search`, `write`, `list`). `search` defaults to every scope of every project; `write` defaults to `project`; `list` defaults to all scopes.',
      ),
    content: z.string().optional().describe('Markdown content (for `write` action).'),
    sha: z.string().optional().describe('Memory repository commit sha (for `revert` action).'),
  })
  .strict();

export type MemoryToolInput = z.infer<typeof MemoryToolInputSchema>;

export interface IMemoryTool extends AgentTool<MemoryToolInput> {
  readonly _serviceBrand: undefined;
}

export const IMemoryTool = createDecorator<IMemoryTool>('memoryTool');

export class MemoryTool implements IMemoryTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'Memory' as const;
  readonly sideEffect = ToolSideEffects.write;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(MemoryToolInputSchema);

  private migrationDone = false;

  constructor(
    @IMemoryStore private readonly store: IMemoryStore,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IMemoryRepo private readonly repo: IMemoryRepo,
    @IFlagService private readonly flags: IFlagService,
    @IHostProcessService private readonly process: IHostProcessService,
    @ILogService private readonly log: ILogService,
    private readonly options: { readonly gitTimeoutMs?: number; readonly lockWaitMs?: number } = {},
  ) {}

  resolveExecution(args: MemoryToolInput): ToolExecution {
    const action = args.action;

    return {
      description: t('toolsV2.memory.memoryAction', { action: action }),
      approvalRule: this.name,
      execute: async () => {
        if (action === 'write' || action === 'delete') {
          return this.withMemoryLock((commitAllowed) => this.runAction(args, commitAllowed));
        }
        return this.runAction(args, true);
      },
    };
  }

  private async runAction(args: MemoryToolInput, commitAllowed: boolean) {
    if (
      args.action === 'search' ||
      args.action === 'list' ||
      args.action === 'read' ||
      args.action === 'write' ||
      args.action === 'delete'
    ) {
      await this.migrateLegacyProjectScope();
    }
    switch (args.action) {
      case 'search':
        return this.handleSearch(args);
      case 'read':
        return this.handleRead(args);
      case 'write':
        return this.handleWrite(args, commitAllowed);
      case 'list':
        return this.handleList(args);
      case 'delete':
        return this.handleDelete(args, commitAllowed);
      case 'log':
        return this.handleLog(args);
      case 'revert':
        return this.handleRevert(args);
      default:
        return {
          output: t('toolsV2.memory.unknownAction', { action: args.action }),
          isError: true,
        };
    }
  }

  private async withMemoryLock<T>(task: (commitAllowed: boolean) => Promise<T>): Promise<T> {
    const { mkdir } = await import('node:fs/promises');
    const path = join(this.bootstrap.homeDir, 'locks', 'memory-write.lock');
    await mkdir(dirname(path), { recursive: true });
    const lock = new LockFile(path);
    let locked = false;
    const deadline = Date.now() + (this.options.lockWaitMs ?? MEMORY_LOCK_WAIT_MS);
    for (;;) {
      try {
        locked = await lock.acquire();
      } catch (error) {
        this.log.warn('memory write lock could not be acquired; skipping the git commit', {
          path,
          error,
        });
        break;
      }
      if (locked) break;
      if (Date.now() >= deadline) {
        this.log.warn('memory write lock is held elsewhere; skipping the git commit', { path });
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, MEMORY_LOCK_RETRY_MS));
    }
    try {
      return await task(locked);
    } finally {
      if (locked) lock.releaseSync();
    }
  }

  private async migrateLegacyProjectScope(): Promise<void> {
    if (this.migrationDone) return;
    this.migrationDone = true;
    const cwd = this.sessionContext.cwd;
    const legacy = legacyProjectIdFromCwd(cwd);
    const next = projectIdFromCwd(cwd);
    if (legacy === next) return;
    const { existsSync } = await import('node:fs');
    const { rename } = await import('node:fs/promises');
    const base = memoryDir(this.bootstrap.homeDir);
    const legacyDir = scopeDir(base, 'project', legacy);
    const nextDir = scopeDir(base, 'project', next);
    if (!existsSync(legacyDir) || existsSync(nextDir)) return;
    try {
      await rename(legacyDir, nextDir);
      await this.store.reconcile();
    } catch (error) {
      onUnexpectedError(error);
    }
  }

  private async handleSearch(args: MemoryToolInput) {
    if (!args.query) {
      return { output: t('toolsV2.memory.searchQueryRequired'), isError: true };
    }
    const scope = args.scope;
    const filter = scope === undefined ? undefined : { scope, scopeId: this.resolveScopeId(scope) };
    const results = await this.store.search(args.query, 10, filter);
    if (results.length === 0) {
      return { output: t('toolsV2.memory.noEntriesFound', { query: args.query }) };
    }
    const plural = results.length === 1 ? 'y' : 'ies';
    const lines = [
      t('toolsV2.memory.foundEntries', { count: String(results.length), plural }) + '\n',
    ];
    for (const r of results) {
      lines.push(`## ${r.title}`);
      lines.push(`  path: ${r.path}`);
      lines.push(`  scope: ${r.scope}${r.scopeId ? ` (${r.scopeId})` : ''}`);
      lines.push(`  type: ${r.type}`);
      lines.push(`  score: ${r.score.toFixed(3)}`);
      lines.push(`  snippet: ${r.snippet}`);
      lines.push('');
    }
    return { output: lines.join('\n') };
  }

  private async handleRead(args: MemoryToolInput) {
    if (!args.path) {
      return { output: t('toolsV2.memory.readPathRequired'), isError: true };
    }
    const path = normalizePath(args.path);
    const entry = await this.store.get(path);
    if (entry === undefined) {
      return { output: t('toolsV2.memory.notFound', { path }) };
    }
    const lines = [
      `# ${entry.title}`,
      `path: ${entry.path}`,
      `scope: ${entry.scope}${entry.scopeId ? ` (${entry.scopeId})` : ''}`,
      `type: ${entry.type}`,
      `updated: ${new Date(entry.updatedAt).toISOString()}`,
      '',
      entry.body,
    ];
    return { output: lines.join('\n') };
  }

  private async handleWrite(args: MemoryToolInput, commitAllowed: boolean) {
    if (!args.path) {
      return { output: t('toolsV2.memory.writePathRequired'), isError: true };
    }
    if (!args.content) {
      return { output: t('toolsV2.memory.writeContentRequired'), isError: true };
    }

    const scope = args.scope ?? 'project';
    const scopeId = this.resolveScopeId(scope);
    const fileName = sanitizeFileName(args.path);
    if (fileName === undefined) {
      return {
        output: t('toolsV2.memory.invalidFilename', { path: args.path }),
        isError: true,
      };
    }
    const relPath = buildRelPath(scope, scopeId, fileName);

    if (this.gitMemoryEnabled() && !(await this.hasGitReference(args.content))) {
      return {
        output: t('toolsV2.memory.writeNeedsReference', { path: relPath }),
        isError: true,
      };
    }

    const { stat, mkdir, writeFile } = await import('node:fs/promises');
    const { join: joinPath } = await import('pathe');

    const baseDir = memoryDir(this.bootstrap.homeDir);
    const fullDir = scopeDir(baseDir, scope, scopeId);
    const fullPath = joinPath(fullDir, fileName);

    await mkdir(fullDir, { recursive: true });
    await writeFile(fullPath, args.content, 'utf-8');
    const statInfo = await stat(fullPath);

    const entry = {
      path: relPath,
      scope,
      scopeId,
      type: detectType(args.content),
      title: extractTitle(args.content, fileName),
      body: args.content,
      fingerprint: `${statInfo.size}-${statInfo.mtimeMs}`,
      updatedAt: statInfo.mtimeMs,
    };
    const existing = await this.store.get(relPath);
    await this.store.put(entry);

    if (!this.gitMemoryEnabled()) {
      return {
        output: t('toolsV2.memory.written', {
          path: relPath,
          title: entry.title,
          type: entry.type,
        }),
      };
    }

    if (!commitAllowed) {
      return {
        output: t('toolsV2.memory.writtenNotCommitted', {
          path: relPath,
          title: entry.title,
          type: entry.type,
        }),
      };
    }

    const committed = await this.repo.commit(
      `${existing === undefined ? 'remember' : 'update'}: ${entry.title}`,
    );
    if (!committed) {
      return {
        output: t('toolsV2.memory.writtenNotCommitted', {
          path: relPath,
          title: entry.title,
          type: entry.type,
        }),
      };
    }
    const commits = await this.repo.logCommits(1);
    const sha = commits[0]?.sha ?? '';
    await this.store.put({
      ...entry,
      ...(sha.length > 0 ? { sha } : {}),
      intent: entry.title,
      appliesTo: parseAppliesTo(args.content),
    });
    return {
      output: t('toolsV2.memory.writtenCommitted', {
        path: relPath,
        title: entry.title,
        type: entry.type,
        sha,
      }),
    };
  }

  private async handleLog(_args: MemoryToolInput) {
    const commits = await this.repo.logCommits(20);
    const lines = [t('toolsV2.memory.logHeader', { count: String(commits.length) })];
    for (const commit of commits) {
      lines.push(
        t('toolsV2.memory.logLine', {
          sha: commit.sha.slice(0, 7),
          date: commit.date,
          message: commit.message,
        }),
      );
    }
    return { output: lines.join('\n') };
  }

  private async handleRevert(args: MemoryToolInput) {
    if (!args.sha) {
      return { output: t('toolsV2.memory.revertFailed', { sha: '' }), isError: true };
    }
    const reverted = await this.repo.revert(args.sha);
    if (!reverted) {
      return { output: t('toolsV2.memory.revertFailed', { sha: args.sha }), isError: true };
    }
    try {
      await this.store.reconcile();
    } catch (error) {
      onUnexpectedError(error);
    }
    return { output: t('toolsV2.memory.reverted', { sha: args.sha }) };
  }

  private gitMemoryEnabled(): boolean {
    try {
      return this.flags.enabled(GIT_MEMORY_FLAG_ID);
    } catch {
      return false;
    }
  }

  private async hasGitReference(content: string): Promise<boolean> {
    const candidates = [...new Set(content.match(/\b[0-9a-f]{7,40}\b/g) ?? [])].slice(
      0,
      MAX_REFERENCE_CANDIDATES,
    );
    const repos = [this.sessionContext.cwd, memoryDir(this.bootstrap.homeDir)];
    for (const candidate of candidates) {
      const probed = await Promise.all(repos.map((repo) => this.commitExists(repo, candidate)));
      if (probed.some(Boolean)) return true;
    }
    return false;
  }

  private async commitExists(repo: string, sha: string): Promise<boolean> {
    try {
      const child = await this.process.spawn(
        'git',
        ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`],
        { cwd: repo },
      );
      try {
        try {
          child.stdin.end();
        } catch (error) {
          onUnexpectedError(error);
        }
        const drain = async (stream: AsyncIterable<unknown> | undefined): Promise<void> => {
          if (stream === undefined) return;
          for await (const chunk of stream) {
            void chunk;
          }
        };
        const drains = Promise.all([drain(child.stdout), drain(child.stderr)]);
        drains.catch(() => {});

        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => {
            resolve('timeout');
          }, this.options.gitTimeoutMs ?? GIT_COMMAND_TIMEOUT_MS);
          timer.unref?.();
        });
        try {
          const outcome = await Promise.race([
            (async () => {
              await drains;
              return { kind: 'done' as const, code: await child.wait() };
            })(),
            timeout,
          ]);
          if (outcome === 'timeout') {
            await child.kill('SIGKILL').catch(() => {});
            return false;
          }
          return outcome.code === 0;
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      } finally {
        void child.dispose();
      }
    } catch {
      return false;
    }
  }

  private async handleList(args: MemoryToolInput) {
    const allPaths = await this.store.list();
    const scope = args.scope;
    const prefix =
      scope === undefined
        ? undefined
        : scope === 'global'
          ? 'global/'
          : scope === 'project'
            ? `projects/${this.resolveScopeId('project')}/`
            : `sessions/${this.resolveScopeId('session')}/`;

    const filtered = prefix === undefined ? allPaths : allPaths.filter((p) => p.startsWith(prefix));

    if (filtered.length === 0) {
      return { output: t('toolsV2.memory.noFilesFound') };
    }

    const lines = [t('toolsV2.memory.listHeader', { count: String(filtered.length) }) + '\n'];
    const sorted = [...filtered].toSorted();
    for (const p of sorted) {
      const entry = await this.store.get(p);
      if (entry) {
        lines.push(`  ${p} — ${entry.title} [${entry.type}]`);
      } else {
        lines.push(`  ${p}`);
      }
    }
    return { output: lines.join('\n') };
  }

  private async handleDelete(args: MemoryToolInput, commitAllowed: boolean) {
    if (!args.path) {
      return { output: t('toolsV2.memory.deletePathRequired'), isError: true };
    }
    const path = normalizePath(args.path);
    const entry = await this.store.get(path);
    if (entry === undefined) {
      return { output: t('toolsV2.memory.notFound', { path }) };
    }

    const fileName = sanitizeFileName(entry.path.split('/').pop() ?? '');
    if (fileName === undefined) {
      return { output: t('toolsV2.memory.invalidFilename', { path: args.path }), isError: true };
    }

    const { unlink } = await import('node:fs/promises');
    const { join: joinPath } = await import('pathe');
    const fullPath = joinPath(
      scopeDir(memoryDir(this.bootstrap.homeDir), entry.scope, entry.scopeId),
      fileName,
    );
    try {
      await unlink(fullPath);
    } catch (error) {
      onUnexpectedError(error);
    }

    await this.store.delete(path);
    if (!this.gitMemoryEnabled() || !commitAllowed) {
      return {
        output: t(commitAllowed ? 'toolsV2.memory.deleted' : 'toolsV2.memory.deletedNotCommitted', {
          path,
        }),
      };
    }
    const committed = await this.repo.commit(`forget: ${entry.title}`);
    return {
      output: committed
        ? t('toolsV2.memory.deleted', { path })
        : t('toolsV2.memory.deletedNotCommitted', { path }),
    };
  }

  private resolveScopeId(scope: MemoryScope): string {
    if (scope === 'global') return '';
    if (scope === 'project') return projectIdFromCwd(this.sessionContext.cwd);
    return this.sessionContext.sessionId;
  }
}

function normalizePath(path: string): string {
  return path.endsWith('.md') ? path : `${path}.md`;
}

function normalizeFileName(name: string): string {
  return name.endsWith('.md') ? name : `${name}.md`;
}

function sanitizeFileName(name: string): string | undefined {
  const trimmed = name.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) return undefined;
  return normalizeFileName(trimmed);
}

function buildRelPath(scope: MemoryScope, scopeId: string, fileName: string): string {
  if (scope === 'global') return `global/${fileName}`;
  if (scope === 'project') return `projects/${scopeId}/${fileName}`;
  return `sessions/${scopeId}/${fileName}`;
}

registerAgentToolService(IMemoryTool, MemoryTool, {
  name: 'Memory',
  domain: 'memory',
  when: (accessor) =>
    accessor.get(IAgentScopeContext).agentId === 'main' &&
    !accessor.get(IFlagService).enabled(ASSOCIATIVE_MEMORY_FLAG_ID),
});
