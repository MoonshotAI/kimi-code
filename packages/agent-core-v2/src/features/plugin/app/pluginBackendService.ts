import { StringDecoder } from 'node:string_decoder';
import { createDecorator, type LiveRef, ref, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { type EnvironmentResolver, IEnvironmentService } from '#/app/environment/environment';
import { IFlagService } from '#/app/flag/flag';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { Error2, ErrorCodes } from '#/errors';
import type { IHostProcess } from '#/os/interface/hostProcess';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { UI_PLUGINS_FLAG_ID } from './flag';
import { IPluginService } from './plugin';
import { PLUGIN_BACKEND_RUNNER_SCRIPT } from './pluginBackendRunnerScript';
import { normalizePluginId, type PluginBackendRuntimeEntry } from './types';
import { IPluginUiGovernanceService } from './uiGovernance';

export type ExternalHarnessStreamEvent =
  | { readonly type: 'thought_delta'; readonly text: string }
  | { readonly type: 'text_delta'; readonly text: string }
  | {
      readonly type: 'tool_start';
      readonly toolCallId: string;
      readonly toolName?: string;
      readonly title?: string;
      readonly kind?: string;
      readonly input?: unknown;
      readonly locations?: ReadonlyArray<{ readonly path: string; readonly line?: number }>;
    }
  | {
      readonly type: 'tool_update';
      readonly toolCallId: string;
      readonly title?: string;
      readonly status?: 'pending' | 'in_progress' | 'completed' | 'failed';
      readonly outputText?: string;
      readonly diff?: { readonly path: string; readonly oldText?: string; readonly newText: string };
    }
  | {
      readonly type: 'tool_end';
      readonly toolCallId: string;
      readonly status?: 'completed' | 'failed';
      readonly outputText?: string;
      readonly isError?: boolean;
    }
  | {
      readonly type: 'usage';
      readonly inputTokens?: number;
      readonly outputTokens?: number;
      readonly cachedReadTokens?: number;
      readonly cachedWriteTokens?: number;
    };

export interface BackendApprovalRequest {
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly action?: string;
  readonly description: string;
  readonly command?: string;
  readonly path?: string;
  readonly cwd?: string;
}

export interface BackendApprovalResponse {
  readonly approved: boolean;
  readonly scope?: 'once' | 'session';
  readonly reason?: string;
}

export interface BackendQuestionRequest {
  readonly questions: ReadonlyArray<{
    readonly question: string;
    readonly header?: string;
    readonly multiSelect?: boolean;
    readonly options: ReadonlyArray<{ readonly label: string; readonly description?: string }>;
  }>;
}

export interface BackendQuestionResponse {
  readonly answers: Record<string, string>;
  readonly dismissed?: boolean;
}

export interface CallPluginBackendOptions {
  readonly pluginId: string;
  readonly method: string;
  readonly args?: unknown;
  readonly hasArgs?: boolean;
  readonly sessionId?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface StreamPluginBackendOptions extends CallPluginBackendOptions {
  readonly caller?: 'ui' | 'harness';
  readonly onEvent?: (event: ExternalHarnessStreamEvent) => void;
  readonly onRequestApproval?: (req: BackendApprovalRequest) => Promise<BackendApprovalResponse>;
  readonly onRequestQuestion?: (req: BackendQuestionRequest) => Promise<BackendQuestionResponse>;
}

export interface IPluginBackendService {
  readonly _serviceBrand: undefined;
  call(input: CallPluginBackendOptions): Promise<unknown>;
  streamCall(input: StreamPluginBackendOptions): Promise<unknown>;
  stopPlugin(pluginId: string): Promise<void>;
  stopAll(): Promise<void>;
}

export const IPluginBackendService: ServiceIdentifier<IPluginBackendService> = createDecorator<IPluginBackendService>('pluginBackendService');

type RunnerIo = { readonly stdin?: NodeJS.ReadableStream; readonly stdout?: NodeJS.WritableStream };
type PendingBackendRpc = {
  readonly method: string;
  readonly resolve: (v: unknown) => void;
  readonly reject: (e: Error) => void;
  readonly cleanup: () => void;
  readonly onEvent?: (event: ExternalHarnessStreamEvent) => void;
  readonly onRequestApproval?: (req: BackendApprovalRequest) => Promise<BackendApprovalResponse>;
  readonly onRequestQuestion?: (req: BackendQuestionRequest) => Promise<BackendQuestionResponse>;
};
type PooledProc = {
  readonly pluginId: string;
  readonly sig: string;
  readonly proc: IHostProcess;
  readonly lease: Awaited<ReturnType<EnvironmentResolver['acquireWhenReady']>>;
  readonly pending: Map<string, PendingBackendRpc>;
  stderrTail: string;
  closed: boolean;
  stopping?: Promise<void>;
};

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPubMethod = (n: string): boolean => n.length > 0 && n !== 'then' && !n.startsWith('_');
const abortErr = (r?: unknown): Error =>
  r instanceof Error && r.name === 'AbortError' ? r : Object.assign(new Error('Plugin backend call aborted'), { name: 'AbortError' });
const fail = (msg: string): Error2 => new Error2(ErrorCodes.VALIDATION_FAILED, msg);

function safeWriteProcStdin(h: PooledProc, payload: Record<string, unknown>, onErr?: (err: Error) => void): void {
  if (h.closed) {
    onErr?.(fail(`Backend for "${h.pluginId}" is closed`));
    return;
  }
  try {
    h.proc.stdin.write(`${JSON.stringify(payload)}\n`, (err) => {
      if (err) onErr?.(fail(err.message));
    });
  } catch (err) {
    onErr?.(fail(err instanceof Error ? err.message : String(err)));
  }
}

let runnerModPromise: Promise<{ runPluginBackendServer: (entryPath: string, io?: RunnerIo) => Promise<void> }> | undefined;
export async function runPluginBackendServer(entryPath: string, io?: RunnerIo): Promise<void> {
  runnerModPromise ??= import(`data:text/javascript;base64,${Buffer.from(PLUGIN_BACKEND_RUNNER_SCRIPT, 'utf8').toString('base64')}`);
  return (await runnerModPromise).runPluginBackendServer(entryPath, io);
}

export class PluginBackendService extends Service implements IPluginBackendService {
  declare readonly _serviceBrand: undefined;
  private readonly procs = new Map<string, PooledProc>();
  private readonly inflight = new Map<string, Promise<PooledProc>>();
  private readonly reaping = new Set<Promise<void>>();
  private seq = 0;
  private disposed = false;

  constructor(
    @IPluginService private readonly plugins: IPluginService,
    @IEnvironmentService private readonly envResolver: EnvironmentResolver,
    @ref(IPluginUiGovernanceService) govRef?: LiveRef<IPluginUiGovernanceService>,
    @ref(IFlagService) private readonly flagsRef?: LiveRef<IFlagService>,
    @ref(ISessionManager) private readonly sessionsRef?: LiveRef<ISessionManager>,
    @ref(ISessionIndex) private readonly indexRef?: LiveRef<ISessionIndex>,
    @ref(IProjectService) private readonly projectsRef?: LiveRef<IProjectService>,
  ) {
    super();
    this._register(this.plugins.onDidMutate((e) => void this.stopPlugin(e.mutation.id)));
    this._register(this.plugins.onDidReload((e) => e.waitUntil(this.stopAll())));
    const bind = <T>(r: LiveRef<T> | undefined, fn: (v: T) => void) => {
      if (r?.current) fn(r.current);
      else if (r) { let ok = false; this._register(r.onDidChange(() => { if (!ok && r.current) { ok = true; fn(r.current); } })); }
    };
    bind(govRef, (g) => this._register(g.onDidChange((e) => { if (e.kind !== 'settings') void this.stopPlugin(e.pluginId); })));
    bind(flagsRef, (f) => { if (f.onDidChangeFlags) this._register(f.onDidChangeFlags(() => { if (!f.enabled(UI_PLUGINS_FLAG_ID)) void this.stopAll(); })); });
    this.unitBook.register(() => { this.disposed = true; return this.stopAll(); }, 'plugin-backend-shutdown');
  }

  call(input: CallPluginBackendOptions): Promise<unknown> {
    return this.invokeBackend(input, false);
  }

  streamCall(input: StreamPluginBackendOptions): Promise<unknown> {
    return this.invokeBackend(input, true);
  }

  private async invokeBackend(input: StreamPluginBackendOptions, streaming: boolean): Promise<unknown> {
    if (this.disposed) throw fail('Server is shutting down');
    if (input.signal?.aborted) throw abortErr(input.signal.reason);
    if (this.flagsRef?.current && !this.flagsRef.current.enabled(UI_PLUGINS_FLAG_ID)) {
      throw fail('UI plugins experimental flag "ui_plugins" is disabled');
    }
    const pluginId = normalizePluginId(input.pluginId.trim()), method = input.method.trim();
    if (!pluginId || !isPubMethod(method)) throw fail(`Invalid backend method "${method}" on plugin "${pluginId}"`);
    const entry = await this.plugins.backendEntry?.(pluginId);
    if (!entry || !entry.enabled) {
      const info = await this.plugins.getPluginInfo({ id: pluginId, refreshLocalModifications: false });
      if (!info.enabled || info.state !== 'ok') throw fail(`Plugin "${pluginId}" is not enabled`);
      if (!entry) throw fail(`Plugin "${pluginId}" does not declare a backend`);
      throw fail(`Backend on plugin "${pluginId}" is disabled until local-process trust is approved`);
    }
    const handle = await this.acquire(pluginId, entry);
    if ((input.signal as AbortSignal | undefined)?.aborted) throw abortErr(input.signal?.reason);
    const sCtx = await this.resolveSession(input.sessionId);
    const timeoutMs = streaming
      ? (input.timeoutMs && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? Math.floor(input.timeoutMs) : 0)
      : (input.timeoutMs && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? Math.min(Math.floor(input.timeoutMs), 600_000) : 120_000);
    const hasArgs = input.hasArgs ?? input.args !== undefined;
    const caller = input.caller ?? (streaming ? 'harness' : 'ui');
    return this.rpc(
      handle,
      { type: 'call', method, ...(hasArgs ? { args: input.args, hasArgs: true } : {}), ctx: { caller, pluginId, pluginRoot: entry.pluginRoot, ...sCtx } },
      method,
      timeoutMs,
      input.signal,
      input,
    );
  }

  async stopPlugin(id: string): Promise<void> {
    const key = normalizePluginId(id);
    await this.inflight.get(key)?.catch(() => undefined);
    const cur = this.procs.get(key);
    if (cur) { this.procs.delete(key); await this.killHandle(cur, `Plugin "${key}" backend stopped`); }
    if (this.reaping.size > 0) await Promise.allSettled(this.reaping);
  }

  async stopAll(): Promise<void> {
    await Promise.allSettled([...new Set([...this.procs.keys(), ...this.inflight.keys()])].map((id) => this.stopPlugin(id)));
    if (this.reaping.size > 0) await Promise.allSettled(this.reaping);
  }

  private async resolveSession(raw?: string): Promise<Record<string, string>> {
    const sid = raw?.trim() ?? '';
    if (!sid) return {};
    const live = this.sessionsRef?.current?.get(sid);
    if (live) {
      try {
        const sc = live.accessor.get(ISessionContext);
        let cwd = sc.cwd;
        try { cwd = live.accessor.get(ISessionWorkspaceContext).workDir || cwd; } catch {}
        const proj = await this.projectsRef?.current?.get(sc.workspaceId).catch(() => undefined);
        return { sessionId: sc.sessionId, cwd, workspaceRoot: proj?.root ?? cwd };
      } catch {}
    }
    const idx = await this.indexRef?.current?.get(sid).catch(() => undefined);
    if (!idx) return {};
    const proj = await this.projectsRef?.current?.get(idx.projectId).catch(() => undefined);
    const cwd = idx.cwd ?? proj?.root;
    return cwd ? { sessionId: idx.id, cwd, workspaceRoot: proj?.root ?? cwd } : {};
  }

  private async acquire(pluginId: string, entry: PluginBackendRuntimeEntry): Promise<PooledProc> {
    const sig = JSON.stringify([entry.command, entry.args, entry.cwd, Object.entries(entry.env).toSorted(([a], [b]) => a.localeCompare(b)), entry.resolvedEntry]);
    const existing = this.procs.get(pluginId);
    if (existing && !existing.closed && existing.sig === sig) return existing;
    const active = this.inflight.get(pluginId);
    if (active) { const w = await active; if (!w.closed && w.sig === sig) return w; }
    const task = (async () => {
      if (this.disposed) throw fail('Server is shutting down');
      const cur = this.procs.get(pluginId);
      if (cur && !cur.closed && cur.sig === sig) return cur;
      if (cur) { this.procs.delete(pluginId); await this.killHandle(cur, 'Backend restarted'); }
      const spawned = await this.spawnProc(pluginId, entry, sig);
      if (this.disposed) { await this.killHandle(spawned, 'Server is shutting down'); throw fail('Server is shutting down'); }
      this.procs.set(pluginId, spawned);
      return spawned;
    })();
    this.inflight.set(pluginId, task);
    try { return await task; } finally { if (this.inflight.get(pluginId) === task) this.inflight.delete(pluginId); }
  }

  private async spawnProc(pluginId: string, entry: PluginBackendRuntimeEntry, sig: string): Promise<PooledProc> {
    const lease = await this.envResolver.acquireWhenReady({ environmentId: 'local' }, ['process']);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    Object.assign(env, entry.env);
    let proc: IHostProcess;
    try { proc = lease.track(await lease.environment.process!.spawn(entry.command, entry.args, { cwd: entry.cwd, env })); }
    catch (e) { lease.dispose(); throw fail(`Failed to start backend for "${pluginId}": ${e instanceof Error ? e.message : String(e)}`); }
    const h: PooledProc = { pluginId, sig, lease, proc, pending: new Map(), stderrTail: '', closed: false };
    const dec = new StringDecoder('utf8');
    let buf = '';
    const handleControlReq = async (callId: string, reqId: string, kind: string, payload: unknown, w: PendingBackendRpc): Promise<void> => {
      try {
        let result: unknown;
        if (kind === 'approval') {
          if (!w.onRequestApproval) result = { approved: false, reason: 'Approval handler unavailable' };
          else result = await w.onRequestApproval((isRec(payload) ? payload : { description: 'Approval requested' }) as unknown as BackendApprovalRequest);
        } else if (kind === 'question') {
          if (!w.onRequestQuestion) result = { answers: {}, dismissed: true };
          else result = await w.onRequestQuestion((isRec(payload) ? payload : { questions: [] }) as unknown as BackendQuestionRequest);
        } else {
          throw new Error(`Unsupported control request kind "${kind}"`);
        }
        safeWriteProcStdin(h, { id: callId, reqId, type: 'control.response', ok: true, result });
      } catch (err) {
        safeWriteProcStdin(h, { id: callId, reqId, type: 'control.response', ok: false, message: err instanceof Error ? err.message : String(err) });
      }
    };
    const onLine = (raw: string): void => {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (!line) return;
      let msg: unknown;
      try { msg = JSON.parse(line); } catch { return; }
      if (!isRec(msg) || (typeof msg['id'] !== 'string' && typeof msg['id'] !== 'number')) return;
      const callKey = String(msg['id']);
      const w = h.pending.get(callKey);
      if (!w) return;
      if (msg['type'] === 'event') {
        if (isRec(msg['event']) && typeof msg['event']['type'] === 'string') {
          try { w.onEvent?.(msg['event'] as unknown as ExternalHarnessStreamEvent); } catch {}
        }
        return;
      }
      if (msg['type'] === 'control.request') {
        const reqId = typeof msg['reqId'] === 'string' ? msg['reqId'] : '';
        const kind = typeof msg['kind'] === 'string' ? msg['kind'] : '';
        if (reqId) void handleControlReq(callKey, reqId, kind, msg['payload'], w);
        return;
      }
      h.pending.delete(callKey); w.cleanup();
      if (msg['ok'] === true) w.resolve(Object.hasOwn(msg, 'result') ? msg['result'] : null);
      else w.reject(fail(typeof msg['message'] === 'string' && msg['message'] ? msg['message'] : `Backend call "${w.method}" failed`));
    };
    const drain = () => { for (;;) { const i = buf.indexOf('\n'); if (i === -1) break; const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine(l); } };
    const onClose = (exited: boolean) => {
      if (h.closed) return;
      h.closed = true;
      if (this.procs.get(pluginId) === h) this.procs.delete(pluginId);
      buf += dec.end(); drain(); if (buf) { const t = buf; buf = ''; onLine(t); }
      const msg = `Backend process for "${pluginId}" exited${h.stderrTail.trim() ? `: ${h.stderrTail.trim()}` : ''}`;
      for (const [id, w] of Array.from(h.pending)) { h.pending.delete(id); w.cleanup(); w.reject(fail(msg)); }
      if (exited) { void proc.dispose(); lease.dispose(); } else void this.killHandle(h, msg);
    };
    proc.stdin.on('error', () => {});
    proc.stdout.on('data', (c: Buffer | string) => { if (!h.closed) { buf += typeof c === 'string' ? c : dec.write(c); drain(); } });
    proc.stdout.on('end', () => onClose(false));
    proc.stdout.on('close', () => onClose(false));
    proc.stdout.on('error', () => onClose(false));
    proc.stderr.on('data', (c: Buffer | string) => { h.stderrTail = (h.stderrTail + (typeof c === 'string' ? c : c.toString('utf8'))).slice(-4096); });
    proc.stderr.on('error', () => {});
    void proc.wait().then(() => onClose(true), () => onClose(true));
    try { await this.rpc(h, { type: 'ping' }, '__ping__', 30_000); } catch (e) { await this.killHandle(h, 'Startup failed'); throw e; }
    return h;
  }

  private rpc(
    h: PooledProc,
    frame: Record<string, unknown>,
    method: string,
    timeoutMs: number,
    signal?: AbortSignal,
    hooks?: Pick<StreamPluginBackendOptions, 'onEvent' | 'onRequestApproval' | 'onRequestQuestion'>,
  ): Promise<unknown> {
    if (h.closed || this.disposed) return Promise.reject(fail(`Backend for "${h.pluginId}" is closed`));
    const id = `r_${++this.seq}`;
    return new Promise((resolve, reject) => {
      let onAbort: (() => void) | undefined;
      const cancel = () => safeWriteProcStdin(h, { type: 'cancel', id });
      const timer = timeoutMs > 0
        ? setTimeout(() => { if (h.pending.delete(id)) { cleanup(); cancel(); reject(fail(`Backend method "${method}" timed out after ${timeoutMs}ms`)); } }, timeoutMs)
        : undefined;
      timer?.unref?.();
      const cleanup = () => { if (timer !== undefined) clearTimeout(timer); if (onAbort && signal) signal.removeEventListener('abort', onAbort); };
      if (signal) {
        onAbort = () => { if (h.pending.delete(id)) { cleanup(); cancel(); reject(abortErr(signal.reason)); } };
        if (signal.aborted) { cleanup(); reject(abortErr(signal.reason)); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      h.pending.set(id, {
        method,
        resolve,
        reject,
        cleanup,
        ...(hooks?.onEvent !== undefined ? { onEvent: hooks.onEvent } : {}),
        ...(hooks?.onRequestApproval !== undefined ? { onRequestApproval: hooks.onRequestApproval } : {}),
        ...(hooks?.onRequestQuestion !== undefined ? { onRequestQuestion: hooks.onRequestQuestion } : {}),
      });
      safeWriteProcStdin(h, { id, ...frame }, (err) => {
        if (h.pending.delete(id)) { cleanup(); reject(err); }
      });
    });
  }

  private killHandle(h: PooledProc, reason: string): Promise<void> {
    if (h.stopping) return h.stopping;
    h.closed = true;
    for (const [id, w] of Array.from(h.pending)) { h.pending.delete(id); w.cleanup(); w.reject(fail(reason)); }
    const task = (async () => {
      try { h.proc.stdin.end(); } catch {}
      const wait = (ms: number) => Promise.race([h.proc.wait().then(() => true, () => true), new Promise<false>((r) => { const t = setTimeout(() => r(false), ms); t.unref?.(); })]);
      try { if (!(await wait(250))) { await h.proc.kill(); if (!(await wait(800))) await h.proc.kill('SIGKILL'); } } catch {}
      void h.proc.dispose(); h.lease.dispose();
    })();
    h.stopping = task;
    this.reaping.add(task);
    void task.finally(() => this.reaping.delete(task));
    return task;
  }
}
