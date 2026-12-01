import { writeFile, readdir, stat } from 'node:fs/promises';

import { t } from '@moonshot-ai/kimi-i18n';
import { join, resolve, isAbsolute } from 'pathe';

import type { ILogService } from '#/_base/log/log';
import { IAgentProfileService } from '#/agent/profile/profile';
import type { WebSearchProvider } from '#/agent/tools/web-search/web-search';
import type { IHostTimerHandle, IHostTimers } from '#/os/interface/hostTimers';
import type { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { ISessionSubagentService } from '#/session/subagent/subagent';

import { WORKFLOW_SANDBOX_WORKER_SOURCE } from './workflowSandboxWorker';
import type { WorkflowRunEntry, AgentOpts } from './workflowTypes';

const MAX_CONCURRENT = Math.min(16, 2 * (navigator?.hardwareConcurrency ?? 4));

const GLOB_WALK_IGNORED_DIRS = new Set(['node_modules', '.git']);
const MAX_GLOB_WALK_DEPTH = 8;
const MAX_GLOB_RESULTS = 1000;

export const WORKFLOW_DEADLINE_DEFAULT_MS = 30 * 60 * 1000;

export const WORKFLOW_SYNC_PREFIX_LIMIT_MS = 30_000;

export const WORKFLOW_DEADLINE_ERROR_MESSAGE = 'Workflow script deadline exceeded';

export const WORKFLOW_CANCELLED_ERROR_MESSAGE = 'Workflow cancelled';

const WORKFLOW_WORKER_EXITED_MESSAGE = 'Workflow worker exited before the script settled';

interface ExecHookOptions {
  readonly timeoutMs?: number;
  readonly cwd?: string;
}

interface FetchHookOptions {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

interface SandboxErrorShape {
  readonly message: string;
  readonly name: string;
}

type SandboxMessage =
  | { readonly type: 'call'; readonly id: number; readonly hook: string; readonly args: unknown[] }
  | { readonly type: 'done'; readonly value?: unknown }
  | { readonly type: 'failed'; readonly error: SandboxErrorShape };

const SYSTEM_HOST_TIMERS: IHostTimers = {
  _serviceBrand: undefined,
  setClampedTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  setTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

class Semaphore {
  private available: number;
  private readonly waiters: (() => void)[] = [];

  constructor(max: number) {
    this.available = max;
  }

  async acquire(): Promise<() => void> {
    if (this.available <= 0) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.available--;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.available++;
      const next = this.waiters.shift();
      if (next) next();
    };
  }
}

export interface WorkflowRuntimeDeps {
  readonly lifecycle: IAgentLifecycleService;
  readonly subagents: ISessionSubagentService;
  readonly sessionContext: ISessionContext;
  readonly log: ILogService;
  readonly callerAgentId: string;
  readonly workspaceRoot: string;
  readonly webSearchProvider?: WebSearchProvider;
}

export interface WorkflowRunOptions {
  readonly script: string;
  readonly args?: unknown;
  readonly deps: WorkflowRuntimeDeps;
  readonly entry: WorkflowRunEntry;
  readonly deadlineMs?: number;
  readonly syncPrefixLimitMs?: number;
  readonly timers?: IHostTimers;
  readonly onDeadlineAborted?: () => void;
}

export async function executeWorkflow(opts: WorkflowRunOptions): Promise<unknown> {
  const { script, args, deps, entry } = opts;
  const deadlineMs = opts.deadlineMs ?? WORKFLOW_DEADLINE_DEFAULT_MS;
  const syncPrefixLimitMs = opts.syncPrefixLimitMs ?? WORKFLOW_SYNC_PREFIX_LIMIT_MS;
  const timers = opts.timers ?? SYSTEM_HOST_TIMERS;
  const onDeadlineAborted = opts.onDeadlineAborted ?? (() => {});

  const sem = new Semaphore(MAX_CONCURRENT);
  const workspaceRoot = deps.workspaceRoot;

  const agentHook = async (prompt: string, agentOpts?: AgentOpts): Promise<unknown> => {
    if (typeof prompt !== 'string' || prompt.length === 0) return null;
    const release = await sem.acquire();
    try {
      entry.agentCount++;
      const result = await spawnAgent(prompt, agentOpts ?? {}, deps, entry);
      return result;
    } catch (error) {
      deps.log.warn('workflow.agent.failed', {
        label: agentOpts?.label,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    } finally {
      release();
    }
  };

  const phaseHook = (title: string): void => {
    entry.currentPhase = title;
    deps.log.debug('workflow.phase', { runId: entry.runId, phase: title });
  };

  const logHook = (message: string): void => {
    deps.log.debug('workflow.log', { runId: entry.runId, message });
  };

  const readFileHook = async (path: string): Promise<string> => {
    const resolved = resolveInWorkspace(workspaceRoot, path);
    return Bun.file(resolved).text();
  };

  const writeFileHook = async (path: string, content: string): Promise<void> => {
    const resolved = resolveInWorkspace(workspaceRoot, path);
    await writeFile(resolved, content, 'utf-8');
  };

  const globHook = async (pattern: string): Promise<string[]> => {
    const regex = globToRegex(pattern);
    const results: string[] = [];
    await walkDir(workspaceRoot, '', (relPath) => {
      if (results.length >= MAX_GLOB_RESULTS) return;
      if (regex.test(relPath)) results.push(relPath);
    });
    return results;
  };

  const existsHook = async (path: string): Promise<boolean> => {
    try {
      const resolved = resolveInWorkspace(workspaceRoot, path);
      await stat(resolved);
      return true;
    } catch {
      return false;
    }
  };

  const execHook = async (
    command: string,
    opts?: ExecHookOptions,
  ): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }> => {
    const cwd = opts?.cwd ? resolveInWorkspace(workspaceRoot, opts.cwd) : workspaceRoot;
    try {
      const cmd =
        process.platform === 'win32'
          ? ['cmd.exe', '/d', '/s', '/c', `"${command}"`]
          : ['sh', '-c', command];
      const proc = Bun.spawn(cmd, {
        cwd,
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: opts?.timeoutMs ?? 30_000,
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { stdout: stdout ?? '', stderr: stderr ?? '', exitCode: code ?? 0 };
    } catch (error: unknown) {
      return { stdout: '', stderr: String(error), exitCode: 1 };
    }
  };

  const fetchHook = async (
    url: string,
    opts?: FetchHookOptions,
  ): Promise<{ readonly ok: boolean; readonly status: number; readonly body: string }> => {
    try {
      const response = await globalThis.fetch(url, {
        method: opts?.method ?? 'GET',
        headers: opts?.headers,
        body: opts?.body,
        signal: AbortSignal.timeout(15_000),
      });
      const body = await response.text();
      return { ok: response.ok, status: response.status, body };
    } catch (error) {
      return { ok: false, status: 0, body: String(error) };
    }
  };

  const searchHook = async (
    query: string,
  ): Promise<
    readonly { readonly title: string; readonly url: string; readonly snippet: string }[]
  > => {
    const provider = deps.webSearchProvider;
    if (provider === undefined) {
      deps.log.warn('workflow.search.unavailable', { runId: entry.runId });
      return [];
    }
    try {
      const results = await provider.search(query);
      return results.map((r) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        snippet: r.snippet ?? '',
      }));
    } catch (error) {
      deps.log.warn('workflow.search.failed', {
        runId: entry.runId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  };

  const { Worker } = await import('node:worker_threads');

  const invokeHook = (hook: string, args: unknown[]): unknown => {
    switch (hook) {
      case 'agent':
        return agentHook(args[0] as string, args[1] as AgentOpts | undefined);
      case 'phase':
        return phaseHook(args[0] as string);
      case 'log':
        return logHook(args[0] as string);
      case 'readFile':
        return readFileHook(args[0] as string);
      case 'writeFile':
        return writeFileHook(args[0] as string, args[1] as string);
      case 'glob':
        return globHook(args[0] as string);
      case 'exists':
        return existsHook(args[0] as string);
      case 'fetch':
        return fetchHook(args[0] as string, args[1] as FetchHookOptions | undefined);
      case 'search':
        return searchHook(args[0] as string);
      case 'exec':
        return execHook(args[0] as string, args[1] as ExecHookOptions | undefined);
      default:
        throw new Error(`Unknown workflow hook: ${hook}`);
    }
  };

  const worker = new Worker(WORKFLOW_SANDBOX_WORKER_SOURCE, { eval: true });
  let settled = false;

  let deadlineTimer: IHostTimerHandle | undefined;
  let onAbort: (() => void) | undefined;
  const deadlinePromise = new Promise<never>((_resolve, reject) => {
    deadlineTimer = timers.setTimeout(() => {
      entry.abortController.abort(new Error(WORKFLOW_DEADLINE_ERROR_MESSAGE));
      onDeadlineAborted();
      reject(new Error(WORKFLOW_DEADLINE_ERROR_MESSAGE));
    }, deadlineMs);
  });
  const abortPromise = new Promise<never>((_resolve, reject) => {
    const signal = entry.abortController.signal;
    const rejectWithReason = (): void => {
      const reason = signal.reason;
      reject(
        reason instanceof Error
          ? reason
          : new Error(reason ? String(reason) : WORKFLOW_CANCELLED_ERROR_MESSAGE),
      );
    };
    if (signal.aborted) {
      rejectWithReason();
      return;
    }
    onAbort = rejectWithReason;
    signal.addEventListener('abort', rejectWithReason, { once: true });
  });

  const postReply = (
    id: number,
    ok: boolean,
    value: unknown,
    error?: SandboxErrorShape,
  ): void => {
    if (settled) return;
    try {
      worker.postMessage({ type: 'result', id, ok, value, error });
    } catch (postError) {
      worker.postMessage({ type: 'result', id, ok: false, error: toSandboxError(postError) });
    }
  };

  const workerResult = new Promise<unknown>((resolve, reject) => {
    worker.on('message', (message: SandboxMessage) => {
      if (message.type === 'done') {
        resolve(message.value);
        return;
      }
      if (message.type === 'failed') {
        reject(toWorkflowError(message.error));
        return;
      }
      void Promise.resolve()
        .then(() => invokeHook(message.hook, message.args))
        .then(
          (value) => postReply(message.id, true, value),
          (error: unknown) => postReply(message.id, false, undefined, toSandboxError(error)),
        );
    });
    worker.on('error', (error) => reject(error));
    worker.on('exit', () => {
      if (!settled) reject(new Error(WORKFLOW_WORKER_EXITED_MESSAGE));
    });
  });

  try {
    worker.postMessage({
      type: 'run',
      script,
      args,
      syncPrefixLimitMs: Math.min(deadlineMs, syncPrefixLimitMs),
    });

    const result = await Promise.race([workerResult, deadlinePromise, abortPromise]);
    return result;
  } finally {
    settled = true;
    if (deadlineTimer !== undefined) timers.clearTimeout(deadlineTimer);
    if (onAbort) entry.abortController.signal.removeEventListener('abort', onAbort);
    await worker.terminate();
  }
}

async function spawnAgent(
  prompt: string,
  opts: AgentOpts,
  deps: WorkflowRuntimeDeps,
  entry: WorkflowRunEntry,
): Promise<unknown> {
  const { lifecycle, subagents, callerAgentId } = deps;

  let fullPrompt = prompt;
  if (opts.schema) {
    fullPrompt = `${prompt}\n\nYou MUST respond with a JSON object matching this schema:\n${JSON.stringify(opts.schema, null, 2)}\n\nReturn ONLY the JSON object, no markdown fences, no explanation.`;
  }

  const callerHandle = deps.lifecycle.handleOf(deps.callerAgentId);
  const callerData = callerHandle?.accessor.get(IAgentProfileService).data();
  const modelAlias = opts.model ?? callerData?.modelAlias;
  if (modelAlias === undefined) {
    throw new Error(t('v2Errors.callerAgentNoModel'));
  }

  const handle = await lifecycle.create({
    binding: {
      profile: opts.agentType ?? 'coder',
      model: modelAlias,
      thinking: callerData?.thinkingLevel,
    },
    labels: {
      parentAgentId: callerAgentId,
      workflowRunId: entry.runId,
      ...(opts.label ? { workflowLabel: opts.label } : {}),
    },
  });

  const controller = new AbortController();
  const unlink = linkSignals(entry.abortController.signal, controller);

  try {
    const runHandle = await subagents.run(
      handle,
      { kind: 'prompt', prompt: fullPrompt },
      { signal: controller.signal },
    );

    const { summary } = await runHandle.completion;

    if (opts.schema) {
      return parseJsonResult(summary);
    }
    return summary;
  } finally {
    unlink();
    await lifecycle.remove(handle).catch(() => {});
  }
}

function parseJsonResult(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (match && match[1]) {
      try {
        return JSON.parse(match[1].trim());
      } catch {}
    }
    const objMatch = text.match(/\{[\s\S]*\}/);
    if (objMatch) {
      try {
        return JSON.parse(objMatch[0]);
      } catch {}
    }
    return null;
  }
}

function resolveInWorkspace(root: string, path: string): string {
  if (isAbsolute(path) || path.split(/[/\\]/).includes('..')) {
    throw new Error(t('v2Errors.pathEscapesWorkspace', { path }));
  }
  const resolved = resolve(join(root, path));
  const rootWithSep = resolve(root).replace(/[/\\]+$/, '');
  if (resolved !== rootWithSep && !resolved.startsWith(`${rootWithSep}/`)) {
    throw new Error(t('v2Errors.pathEscapesWorkspace', { path }));
  }
  return resolved;
}

function globToRegex(pattern: string): RegExp {
  return new RegExp(`^${translateGlob(pattern)}$`);
}

function translateGlob(pattern: string): string {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        i++;
        if (pattern[i + 1] === '/') {
          i++;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      out += '[^/]';
      continue;
    }
    if (char === '{') {
      const close = pattern.indexOf('}', i);
      if (close > i) {
        const alternatives = pattern.slice(i + 1, close).split(',');
        out += `(?:${alternatives.map((alternative) => translateGlob(alternative)).join('|')})`;
        i = close;
        continue;
      }
    }
    out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return out;
}

async function walkDir(
  base: string,
  rel: string,
  fn: (relPath: string) => void,
  depth = 0,
): Promise<void> {
  if (depth > MAX_GLOB_WALK_DEPTH) return;
  let entries: string[];
  try {
    entries = await readdir(join(base, rel));
  } catch {
    return;
  }
  for (const name of entries) {
    const childRel = rel ? `${rel}/${name}` : name;
    const full = join(base, childRel);
    try {
      const s = await stat(full);
      if (s.isDirectory()) {
        if (GLOB_WALK_IGNORED_DIRS.has(name)) continue;
        await walkDir(base, childRel, fn, depth + 1);
      } else {
        fn(childRel);
      }
    } catch {}
  }
}

function linkSignals(parent: AbortSignal, child: AbortController): () => void {
  if (parent.aborted) {
    child.abort(parent.reason);
    return () => {};
  }
  const onAbort = (): void => {
    child.abort(parent.reason);
  };
  parent.addEventListener('abort', onAbort, { once: true });
  return () => {
    parent.removeEventListener('abort', onAbort);
  };
}

function toSandboxError(error: unknown): SandboxErrorShape {
  if (error instanceof Error) return { message: error.message, name: error.name };
  return { message: String(error), name: 'Error' };
}

function toWorkflowError(shape: SandboxErrorShape): Error {
  const error = new Error(shape.message);
  error.name = shape.name;
  return error;
}
