import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { createDecorator, type LiveRef, ref, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { parseBooleanEnv } from '#/_base/utils/env';
import {
  AcpJsonRpcError,
  AcpStdioConnection,
  buildScrubbedProcessEnv,
  type AcpContentBlock,
  type AcpInitializeResult,
  type AcpPermissionOption,
  type AcpPromptResult,
  type AcpRequestPermissionParams,
  type AcpRequestPermissionResult,
  type AcpSessionNewResult,
  type AcpSessionUpdatePayload,
  type AcpToolCallContent,
} from '#/agent/acp/acpStdioClient';
import { sanitizeExternalToolName } from '#/agent/acp/externalHarnessProjector';
import { type EnvironmentResolver, IEnvironmentService } from '#/app/environment/environment';
import { IFlagService } from '#/app/flag/flag';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { Error2, ErrorCodes } from '#/errors';
import type { IHostProcess } from '#/os/interface/hostProcess';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { UI_PLUGINS_FLAG_ENV, UI_PLUGINS_FLAG_ID } from './flag';
import { IPluginService } from './plugin';
import { PLUGIN_BACKEND_RUNNER_SCRIPT } from './pluginBackendRunnerScript';
import { IPluginRuntimeProviderService } from './runtimeProviders';
import {
  normalizePluginId,
  type PluginBackendRuntimeEntry,
  type PluginDiagnostic,
  type PluginInfo,
} from './types';
import type {
  AcpLaunchContext,
  AcpLaunchSpec,
  PluginAgentApprovalRequest,
  PluginAgentApprovalResponse,
  PluginAgentCompactResult,
  PluginAgentModelSpec,
  PluginAgentPromptBlock,
  PluginAgentQuestionRequest,
  PluginAgentQuestionResponse,
  PluginAgentSessionEvent,
  PluginAgentSteerInput,
  PluginAgentSteerResult,
  PluginAgentTurnInput,
  PluginAgentTurnResult,
  RegisterPluginAgentInput,
} from './uiContract';
import { IPluginUiGovernanceService } from './uiGovernance';

export type ExternalContextEvent =
  | { readonly type: 'context_usage'; readonly usedTokens: number; readonly maxTokens: number }
  | { readonly type: 'compaction'; readonly status: 'in_progress' | 'completed' | 'failed' | 'cancelled' };

export type ExternalHarnessStreamEvent = PluginAgentSessionEvent;
export type BackendApprovalRequest = PluginAgentApprovalRequest;
export type BackendApprovalResponse = PluginAgentApprovalResponse;
export type BackendQuestionRequest = PluginAgentQuestionRequest;
export type BackendQuestionResponse = PluginAgentQuestionResponse;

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

export interface OpenPluginAgentSessionInput {
  readonly pluginId: string;
  readonly providerId: string;
  readonly sessionId: string;
  readonly agentId: string;
  readonly persistence?: string;
  readonly externalSessionId?: string;
  readonly onEvent: (event: PluginAgentSessionEvent) => void;
  readonly onRequestApproval: (req: BackendApprovalRequest) => Promise<BackendApprovalResponse>;
  readonly onRequestQuestion: (req: BackendQuestionRequest) => Promise<BackendQuestionResponse>;
  readonly signal?: AbortSignal;
}

export interface IPluginAgentSessionHandle {
  readonly handleId: string;
  readonly pluginId: string;
  readonly providerId: string;
  readonly hasSteer: boolean;
  readonly hasCompact: boolean;
  readonly hasCancel: boolean;
  readonly isClosed: boolean;
  send(turn: Omit<PluginAgentTurnInput, 'signal'>, signal?: AbortSignal): Promise<PluginAgentTurnResult>;
  steer(input: PluginAgentSteerInput): Promise<PluginAgentSteerResult>;
  compact(instruction: string | undefined, signal?: AbortSignal): Promise<PluginAgentCompactResult>;
  cancel(): Promise<void>;
  close(): Promise<void>;
}

export interface IPluginBackendService {
  readonly _serviceBrand: undefined;
  call(input: CallPluginBackendOptions): Promise<unknown>;
  streamCall(input: StreamPluginBackendOptions): Promise<unknown>;
  openAgentSession(input: OpenPluginAgentSessionInput): Promise<IPluginAgentSessionHandle>;
  reconcile(): Promise<void>;
  stopPlugin(pluginId: string): Promise<void>;
  stopAll(): Promise<void>;
}

export const IPluginBackendService: ServiceIdentifier<IPluginBackendService> = createDecorator<IPluginBackendService>('pluginBackendService');

type RunnerIo = { readonly stdin?: NodeJS.ReadableStream; readonly stdout?: NodeJS.WritableStream };
type PendingBackendRpc = {
  readonly method: string;
  readonly plainError?: boolean;
  readonly resolve: (v: unknown) => void;
  readonly reject: (e: Error) => void;
  readonly cleanup: () => void;
  readonly onEvent?: (event: ExternalHarnessStreamEvent) => void;
  readonly onRequestApproval?: (req: BackendApprovalRequest) => Promise<BackendApprovalResponse>;
  readonly onRequestQuestion?: (req: BackendQuestionRequest) => Promise<BackendQuestionResponse>;
};
type HostSessionEntry = {
  readonly handleId: string;
  readonly providerId: string;
  readonly onEvent: (event: PluginAgentSessionEvent) => void;
  readonly onRequestApproval: (req: BackendApprovalRequest) => Promise<BackendApprovalResponse>;
  readonly onRequestQuestion: (req: BackendQuestionRequest) => Promise<BackendQuestionResponse>;
  closed: boolean;
};
type RegisteredAcpSpec = {
  readonly id: string;
  readonly models: readonly PluginAgentModelSpec[];
  readonly staticLaunch?: AcpLaunchSpec;
  readonly hasResolveLaunch: boolean;
  readonly hasAuthFallback: boolean;
  readonly hasOnOutputLine: boolean;
  readonly hasOnTurnEnd: boolean;
};
type PooledProc = {
  readonly pluginId: string;
  readonly sig: string;
  readonly proc: IHostProcess;
  readonly lease: Awaited<ReturnType<EnvironmentResolver['acquireWhenReady']>>;
  readonly pending: Map<string, PendingBackendRpc>;
  readonly sessions: Map<string, HostSessionEntry>;
  readonly acpSpecs: Map<string, RegisteredAcpSpec>;
  readonly acpSessions: Map<string, { readonly providerId: string; readonly close: () => Promise<void> }>;
  stderrTail: string;
  closed: boolean;
  stopping?: Promise<void>;
};

const ACP_CANCEL_GRACE_MS = 1_200;
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPubMethod = (n: string): boolean => n.length > 0 && n !== 'then' && n !== 'activate' && !n.startsWith('_');
const abortErr = (r?: unknown): Error =>
  r instanceof Error && r.name === 'AbortError' ? r : Object.assign(new Error('Plugin backend call aborted'), { name: 'AbortError' });
const fail = (msg: string): Error2 => new Error2(ErrorCodes.VALIDATION_FAILED, msg);

function safeWriteProcStdin(h: PooledProc, payload: Record<string, unknown>, onErr?: (err: Error) => void): void {
  if (h.closed) { onErr?.(fail(`Backend for "${h.pluginId}" is closed`)); return; }
  try {
    h.proc.stdin.write(`${JSON.stringify(payload)}\n`, (err) => { if (err) onErr?.(fail(err.message)); });
  } catch (err) {
    onErr?.(fail(err instanceof Error ? err.message : String(err)));
  }
}

function extractAcpChunkText(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(extractAcpChunkText).join('');
  if (!isRec(c)) return '';
  if (typeof c['text'] === 'string') return c['text'];
  return isRec(c['content']) && typeof c['content']['text'] === 'string' ? c['content']['text'] : '';
}

function extractAcpToolOutput(contents: readonly AcpToolCallContent[], rawOut: unknown, conn: AcpStdioConnection): string {
  const parts: string[] = [];
  for (const it of contents) {
    if (!isRec(it)) continue;
    if (it.type === 'content' && it.content?.text) parts.push(it.content.text);
    else if (it.type === 'diff' && typeof it.path === 'string') parts.push(`Updated ${it.path}`);
    else if (it.type === 'terminal' && typeof it.terminalId === 'string') {
      const snap = conn.terminalOutputSnapshot(it.terminalId);
      if (snap) parts.push(snap);
    }
  }
  if (parts.length > 0) return parts.join('\n');
  if (typeof rawOut === 'string') return rawOut;
  if (rawOut !== undefined && rawOut !== null) {
    try { return JSON.stringify(rawOut); } catch { return '[unserializable output]'; }
  }
  return '';
}

function resolveAcpWireModel(turn: { readonly modelId?: string; readonly wireModel?: string; readonly effort?: string }, models: readonly PluginAgentModelSpec[]): string {
  const explicit = turn.wireModel?.trim() ?? '', modelId = turn.modelId?.trim() ?? '', effort = (turn.effort ?? '').trim().toLowerCase();
  if (explicit && explicit !== modelId) return explicit;
  const base = explicit || modelId;
  if (!base) return '';
  const entry = models.find((m) => m.id === base);
  const byEffort = entry?.effortWireModels as Record<string, string | undefined> | undefined;
  const picked = (effort && byEffort?.[effort]) || (entry?.defaultEffort && byEffort?.[entry.defaultEffort]) || (byEffort ? Object.values(byEffort)[0] : undefined);
  return picked?.trim() || entry?.wireModel?.trim() || base;
}

function buildAcpBlocks(prompt: readonly PluginAgentPromptBlock[], priorContext: string): AcpContentBlock[] {
  const out: AcpContentBlock[] = priorContext.trim() ? [{ type: 'text', text: priorContext }] : [];
  for (const b of prompt) {
    if (b.type === 'text' && b.text) out.push({ type: 'text', text: b.text });
    else if (b.type === 'image') out.push({ type: 'image', mimeType: b.mimeType, data: b.data });
  }
  return out.length > 0 ? out : [{ type: 'text', text: '' }];
}

function createHostAcpSessionHandle(
  procHandle: PooledProc,
  handleId: string,
  pluginId: string,
  spec: RegisteredAcpSpec,
  input: OpenPluginAgentSessionInput,
  sessionEntry: HostSessionEntry,
  invokeCallback: (kind: string, payload: unknown, sig?: AbortSignal) => Promise<unknown>,
): IPluginAgentSessionHandle {
  let persistenceId = (input.persistence ?? input.externalSessionId)?.trim() || undefined;
  let conn: AcpStdioConnection | undefined, connSig = '', agentCaps: AcpInitializeResult['agentCapabilities'];
  let boundSessionId: string | undefined, currentWireModel: string | undefined;
  let currentWorkDir = process.cwd(), workspaceRoot = process.cwd(), currentPermMode = 'auto';
  const commandsBySession = new Map<string, boolean>(), pendingLines = new Set<Promise<unknown>>();
  let activeCancel: (() => Promise<void>) | undefined;
  let activeRun: {
    readonly sessionId: string;
    readonly conn: AcpStdioConnection;
    readonly operation: 'turn' | 'compact';
    readonly tools: Map<string, { id: string; name: string; title: string; kind: string; input?: unknown; locations: Array<{ path: string; line?: number }>; diff?: { path: string; oldText?: string; newText: string }; outputText: string; status: 'pending' | 'in_progress' | 'completed' | 'failed'; settled: boolean }>;
    settled: boolean;
    cancelSent: boolean;
    fullText: string;
    compactionId?: string;
    compactionStatus?: 'in_progress' | 'completed' | 'failed' | 'cancelled';
    sawToolCall: boolean;
  } | undefined;

  const isAuto = () => currentPermMode === 'auto' || currentPermMode === 'yolo' || currentPermMode === 'bypassPermissions';
  const emit = (ev: PluginAgentSessionEvent) => { if (!sessionEntry.closed && !procHandle.closed) { try { input.onEvent(ev); } catch {} } };
  const closeConn = async () => {
    const c = conn;
    conn = undefined; connSig = ''; agentCaps = undefined; boundSessionId = undefined; currentWireModel = undefined;
    if (c) await c.close().catch(() => undefined);
  };
  const authorize = async (toolName: string, description: string, extra: Partial<BackendApprovalRequest>) => {
    if (isAuto()) return true;
    const res = await input.onRequestApproval({ toolName, action: description, description, ...extra }).catch(() => ({ approved: false }));
    return res.approved;
  };
  const onPerm = async (params: AcpRequestPermissionParams): Promise<AcpRequestPermissionResult> => {
    const pick = (kinds: readonly string[]) => kinds.map((k) => params.options.find((o: AcpPermissionOption) => o.kind === k)?.optionId).find(Boolean);
    const allowId = pick(['allow_once', 'allow_always']) ?? params.options.find((o) => !String(o.kind).startsWith('reject'))?.optionId ?? params.options[0]?.optionId;
    const rejectId = pick(['reject_once', 'reject_always']);
    const sel = (id?: string): AcpRequestPermissionResult => (id !== undefined ? { outcome: { outcome: 'selected', optionId: id } } : { outcome: { outcome: 'cancelled' } });
    if (isAuto()) return sel(allowId);
    const tc = params.toolCall, rawIn = isRec(tc?.rawInput) ? tc.rawInput : {};
    const title = tc?.title || 'ACP Action', kind = tc?.kind || 'other';
    const filePath = tc?.locations?.[0]?.path ?? (typeof rawIn['path'] === 'string' ? rawIn['path'] : undefined);
    const res = await input.onRequestApproval({
      ...(tc?.toolCallId ? { toolCallId: tc.toolCallId } : {}),
      toolName: sanitizeExternalToolName(undefined, title, kind),
      action: title,
      description: title,
      ...(typeof rawIn['command'] === 'string' ? { command: rawIn['command'] } : {}),
      ...(filePath ? { path: filePath } : {}),
      ...(typeof rawIn['cwd'] === 'string' ? { cwd: rawIn['cwd'] } : {}),
    }).catch(() => undefined);
    if (!res) return { outcome: { outcome: 'cancelled' } };
    return res.approved ? sel(pick(res.scope === 'session' ? ['allow_always', 'allow_once'] : ['allow_once', 'allow_always']) ?? allowId) : sel(rejectId);
  };

  const onUpdate = (payload: AcpSessionUpdatePayload) => {
    const upd = payload.update, kind = upd.sessionUpdate;
    if (kind === 'available_commands_update') {
      const cmds = upd['availableCommands'];
      if (payload.sessionId) commandsBySession.set(payload.sessionId, Array.isArray(cmds) && cmds.some((c) => isRec(c) && c['name'] === 'compact'));
      return;
    }
    const run = activeRun;
    if (!run || run.settled || run.cancelSent || (payload.sessionId && payload.sessionId !== run.sessionId)) return;
    if (kind === 'usage_update') {
      const used = upd['used'], size = upd['size'];
      if (typeof used === 'number' && Number.isSafeInteger(used) && used >= 0 && typeof size === 'number' && Number.isSafeInteger(size) && size > 0) {
        emit({ type: 'context_usage', usedTokens: used, maxTokens: size });
      }
      return;
    }
    if (kind === 'compaction_update') {
      const cid = upd['compactionId'], st = upd['status'];
      if (typeof cid !== 'string' || !cid || (run.compactionId && cid !== run.compactionId && (run.operation === 'compact' || run.compactionStatus === 'in_progress'))) return;
      if (cid === run.compactionId && run.compactionStatus !== 'in_progress') return;
      if (st === 'in_progress' || st === 'completed' || st === 'failed' || st === 'cancelled') {
        run.compactionId = cid;
        if (run.compactionStatus !== st) { run.compactionStatus = st; emit({ type: 'compaction', status: st }); }
      }
      return;
    }
    if (kind === 'plan') {
      const entries = Array.isArray(upd['entries']) ? upd['entries'] : Array.isArray(upd) ? upd : [];
      const items = entries.filter(isRec).map((it) => {
        const s = typeof it['status'] === 'string' ? it['status'].toLowerCase() : 'pending';
        const status: 'pending' | 'in_progress' | 'done' = s === 'completed' || s === 'done' ? 'done' : s === 'in_progress' || s === 'running' ? 'in_progress' : 'pending';
        const rawTitle = typeof it['title'] === 'string' ? it['title'] : typeof it['content'] === 'string' ? it['content'] : typeof it['text'] === 'string' ? it['text'] : '';
        return { title: rawTitle.trim(), status };
      }).filter((it) => it.title.length > 0);
      if (items.length > 0) emit({ type: 'todos', items });
      return;
    }
    if (kind === 'agent_thought_chunk' || kind === 'agent_message_chunk') {
      const txt = extractAcpChunkText(upd.content);
      if (!txt) return;
      if (kind === 'agent_thought_chunk') emit({ type: 'reasoning', text: txt });
      else { run.fullText += txt; emit({ type: 'text', text: txt }); }
      return;
    }
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return;
    run.sawToolCall = true;
    const tcId = typeof upd.toolCallId === 'string' && upd.toolCallId ? upd.toolCallId : `acp_tc_${randomUUID()}`;
    const prev = run.tools.get(tcId);
    if (prev?.settled) return;
    const contents = Array.isArray(upd.content) ? (upd.content as readonly AcpToolCallContent[]) : [];
    const outputText = extractAcpToolOutput(contents, upd.rawOutput, run.conn);
    const diffHit = contents.find((it): it is Extract<AcpToolCallContent, { type: 'diff' }> => isRec(it) && it.type === 'diff' && typeof it.path === 'string' && typeof it.newText === 'string');
    const diff = diffHit ? { path: diffHit.path, ...(typeof diffHit.oldText === 'string' ? { oldText: diffHit.oldText } : {}), newText: diffHit.newText } : prev?.diff;
    const rawSt = upd.status === 'cancelled' ? 'failed' : upd.status;
    const status = rawSt === 'pending' || rawSt === 'in_progress' || rawSt === 'completed' || rawSt === 'failed' ? rawSt : (prev?.status ?? 'in_progress');
    const toolKind = upd.kind || prev?.kind || 'other', title = upd.title || prev?.title || '';
    const name = prev?.name ?? sanitizeExternalToolName(undefined, title, toolKind);
    const rawInput = upd.rawInput !== undefined ? upd.rawInput : prev?.input;
    const locations: Array<{ path: string; line?: number }> = upd.locations && upd.locations.length > 0 ? [...upd.locations] : (prev?.locations ?? []);
    const next = { id: tcId, name, title: title || name, kind: toolKind, ...(rawInput !== undefined ? { input: rawInput } : {}), locations, ...(diff ? { diff } : {}), outputText: outputText || prev?.outputText || '', status, settled: status === 'completed' || status === 'failed' };
    run.tools.set(tcId, next);
    emit({
      type: 'tool', id: next.id, name: next.name, title: next.title, kind: next.kind,
      ...(next.input !== undefined ? { input: next.input } : {}),
      ...(next.locations.length > 0 ? { locations: next.locations } : {}),
      ...(next.diff ? { diff: next.diff } : {}),
      ...(next.outputText ? { outputText: next.outputText } : {}),
      status: next.status, isError: next.status === 'failed',
    });
  };

  const resolveLaunch = async (ctx: AcpLaunchContext, fallback: boolean, sig?: AbortSignal) => {
    const raw = fallback
      ? (spec.hasAuthFallback ? await invokeCallback('resolveAuthFallbackLaunch', ctx, sig) : undefined)
      : (spec.hasResolveLaunch ? await invokeCallback('resolveLaunch', ctx, sig) : spec.staticLaunch);
    if (!isRec(raw) || typeof raw['command'] !== 'string' || !raw['command'].trim()) {
      if (fallback) return undefined;
      throw new Error(`ACP agent "${spec.id}" did not resolve a valid launch command`);
    }
    const rawEnv = isRec(raw['env']) ? (raw['env'] as Record<string, string>) : undefined;
    const hasPath = rawEnv ? Object.keys(rawEnv).some((k) => k.toUpperCase() === 'PATH') : false;
    const env = hasPath ? { ...rawEnv } : buildScrubbedProcessEnv(process.env, undefined, rawEnv);
    return {
      command: raw['command'].trim(),
      args: Array.isArray(raw['args']) ? raw['args'].map(String) : [],
      cwd: typeof raw['cwd'] === 'string' && raw['cwd'].trim() ? raw['cwd'].trim() : ctx.cwd,
      env,
    };
  };

  const ensureConn = async (launch: { command: string; args: string[]; cwd: string; env: Record<string, string> }, sig?: AbortSignal) => {
    const s = JSON.stringify([launch.command, launch.args, launch.cwd, Object.entries(launch.env).toSorted(([a], [b]) => a.localeCompare(b))]);
    if (conn?.isAlive && connSig === s) return conn;
    await closeConn();
    const c = new AcpStdioConnection({
      command: launch.command, args: launch.args, cwd: launch.cwd, env: launch.env,
      callbacks: {
        onOutputLine: ({ stream, line }) => {
          if (!spec.hasOnOutputLine) return;
          const p = invokeCallback('onOutputLine', { stream, line }).catch(() => undefined);
          pendingLines.add(p); void p.finally(() => pendingLines.delete(p));
        },
        onSessionUpdate: onUpdate,
        onRequestPermission: onPerm,
        authorizeWorkspaceWrite: (target) => authorize('Write', `Write file ${target}`, { path: target }),
        authorizeTerminalCommand: (cmd, cwd) => authorize('Bash', `Run command: ${cmd}`, { command: cmd, cwd }),
        getWorkspaceRoots: () => ({ workDir: currentWorkDir, additionalDirs: workspaceRoot !== currentWorkDir ? [workspaceRoot] : [] }),
      },
    });
    try {
      const init = await c.request<AcpInitializeResult>('initialize', {
        protocolVersion: 1,
        clientCapabilities: { session: { compaction: {} }, fs: { readTextFile: true, writeTextFile: true }, terminal: true },
        clientInfo: { name: 'kimi-code', version: '1.0.0' },
      }, sig);
      conn = c; connSig = s; agentCaps = init?.agentCapabilities;
      return c;
    } catch (err) {
      await c.close().catch(() => undefined);
      throw err;
    }
  };

  const ensureSession = async (ctx: AcpLaunchContext, reset: boolean, sig?: AbortSignal): Promise<{ conn: AcpStdioConnection; sessionId: string } | { sessionMissing: true }> => {
    if (reset) { persistenceId = undefined; boundSessionId = undefined; currentWireModel = undefined; }
    let c = await ensureConn((await resolveLaunch(ctx, false, sig))!, sig);
    if (!reset && persistenceId) {
      if (boundSessionId === persistenceId) return { conn: c, sessionId: persistenceId };
      const method = agentCaps?.sessionCapabilities?.resume ? 'session/resume' : agentCaps?.loadSession ? 'session/load' : undefined;
      if (!method) { persistenceId = undefined; boundSessionId = undefined; return { sessionMissing: true }; }
      try {
        const res = await c.request<Record<string, unknown>>(method, { sessionId: persistenceId, cwd: ctx.cwd, mcpServers: [] }, sig);
        if (isRec(res) && (res['sessionId'] === undefined || res['sessionId'] === persistenceId)) {
          boundSessionId = persistenceId;
          return { conn: c, sessionId: persistenceId };
        }
        persistenceId = undefined; boundSessionId = undefined;
        return { sessionMissing: true };
      } catch (err) {
        if (err instanceof AcpJsonRpcError) { persistenceId = undefined; boundSessionId = undefined; return { sessionMissing: true }; }
        throw err;
      }
    }
    let created: AcpSessionNewResult;
    try {
      created = await c.request<AcpSessionNewResult>('session/new', { cwd: ctx.cwd, mcpServers: [] }, sig);
    } catch (err) {
      if (err instanceof AcpJsonRpcError && err.code === -32000 && spec.hasAuthFallback) {
        const fb = await resolveLaunch(ctx, true, sig);
        if (!fb) throw err;
        await closeConn();
        c = await ensureConn(fb, sig);
        created = await c.request<AcpSessionNewResult>('session/new', { cwd: ctx.cwd, mcpServers: [] }, sig);
      } else throw err;
    }
    const nextId = created?.sessionId?.trim() ?? '';
    if (!nextId) throw new Error('ACP session/new did not return a valid sessionId');
    persistenceId = nextId; boundSessionId = nextId; currentWireModel = undefined;
    return { conn: c, sessionId: nextId };
  };

  const runPrompt = async (c: AcpStdioConnection, sid: string, blocks: AcpContentBlock[], operation: 'turn' | 'compact', sig?: AbortSignal): Promise<PluginAgentTurnResult> => {
    const isCompact = operation === 'compact';
    const run: NonNullable<typeof activeRun> = { sessionId: sid, conn: c, operation, tools: new Map(), settled: false, cancelSent: false, fullText: '', sawToolCall: false };
    const emitCompact = (st: 'in_progress' | 'completed' | 'failed' | 'cancelled') => { if (run.compactionStatus !== st) { run.compactionStatus = st; emit({ type: 'compaction', status: st }); } };
    const settleOpen = (isErr: boolean) => {
      for (const st of run.tools.values()) {
        if (!st.settled) {
          st.settled = true;
          emit({ type: 'tool', id: st.id, name: st.name, title: st.title, kind: st.kind, ...(st.outputText ? { outputText: st.outputText } : {}), status: isErr ? 'failed' : 'completed', isError: isErr });
        }
      }
    };
    const promptPromise = c.request<AcpPromptResult>('session/prompt', { sessionId: sid, prompt: blocks });
    const cancelPrompt = async () => {
      if (run.cancelSent) return;
      run.cancelSent = true;
      c.notify('session/cancel', { sessionId: sid });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = await Promise.race([
        promptPromise.then(() => false, () => false),
        new Promise<boolean>((r) => { timer = setTimeout(() => r(true), ACP_CANCEL_GRACE_MS); timer.unref?.(); }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      if (timedOut && !run.settled) await closeConn();
    };
    activeRun = run; activeCancel = cancelPrompt;
    const onAbort = () => { void cancelPrompt(); };
    if (sig?.aborted) void cancelPrompt();
    else sig?.addEventListener('abort', onAbort, { once: true });

    try {
      const promptRes = await promptPromise;
      run.settled = true;
      if (pendingLines.size > 0) await Promise.allSettled(pendingLines);
      if (run.cancelSent || sig?.aborted || promptRes?.stopReason === 'cancelled') {
        if (isCompact || run.compactionStatus === 'in_progress') emitCompact('cancelled');
        settleOpen(true);
        return { persistence: sid, externalSessionId: sid, stopReason: 'cancelled' };
      }
      settleOpen(false);
      if (promptRes?.usage) {
        emit({ type: 'usage', inputTokens: promptRes.usage.inputTokens ?? 0, outputTokens: promptRes.usage.outputTokens ?? 0, cachedReadTokens: promptRes.usage.cachedReadTokens ?? 0, cachedWriteTokens: promptRes.usage.cachedWriteTokens ?? 0 });
      }
      const stopReason = promptRes?.stopReason || 'end_turn';
      if (isCompact) {
        if (run.compactionStatus !== 'completed' || (stopReason !== 'end_turn' && stopReason !== 'stop' && stopReason !== 'completed') || run.sawToolCall) {
          if (run.compactionStatus === 'in_progress') emitCompact('failed');
          throw new Error('ACP agent did not confirm successful compaction');
        }
        return { persistence: sid, externalSessionId: sid, stopReason: 'end_turn' };
      }
      if (spec.hasOnTurnEnd) {
        const verdict = await invokeCallback('onTurnEnd', { stopReason, lastText: run.fullText }, sig);
        if (isRec(verdict) && verdict['failed'] === true) {
          throw new Error(typeof verdict['message'] === 'string' && verdict['message'] ? verdict['message'] : 'External ACP turn failed');
        }
      }
      return { persistence: sid, externalSessionId: sid, text: run.fullText, stopReason };
    } catch (err) {
      run.settled = true;
      if (run.cancelSent || sig?.aborted) {
        if (isCompact || run.compactionStatus === 'in_progress') emitCompact('cancelled');
        settleOpen(true);
        return { persistence: sid, externalSessionId: sid, stopReason: 'cancelled' };
      }
      if (isCompact || run.compactionStatus === 'in_progress') emitCompact('failed');
      settleOpen(true);
      throw err;
    } finally {
      sig?.removeEventListener('abort', onAbort);
      if (activeRun === run) { activeRun = undefined; activeCancel = undefined; }
    }
  };

  const closeSelf = async () => {
    if (sessionEntry.closed) return;
    sessionEntry.closed = true;
    procHandle.sessions.delete(handleId);
    procHandle.acpSessions.delete(handleId);
    if (activeCancel) await activeCancel().catch(() => undefined);
    await closeConn();
  };
  procHandle.acpSessions.set(handleId, { providerId: spec.id, close: closeSelf });

  return {
    handleId, pluginId, providerId: spec.id, hasSteer: true, hasCompact: true, hasCancel: true,
    get isClosed() { return sessionEntry.closed || procHandle.closed; },
    send: async (turn, sig) => {
      if (sessionEntry.closed || procHandle.closed) throw new Error('ACP session is closed');
      if (sig?.aborted) return { ...(persistenceId ? { persistence: persistenceId, externalSessionId: persistenceId } : {}), stopReason: 'cancelled' };
      const incoming = (turn.persistence ?? (turn as { externalSessionId?: string }).externalSessionId)?.trim();
      if (!turn.resetSession && incoming && incoming !== persistenceId) { persistenceId = incoming; boundSessionId = undefined; }
      currentWorkDir = turn.cwd || turn.workspaceRoot || process.cwd();
      workspaceRoot = turn.workspaceRoot || currentWorkDir;
      currentPermMode = turn.permissionMode || 'auto';
      const wireModel = resolveAcpWireModel(turn, spec.models);
      const ctx: AcpLaunchContext = {
        sessionId: input.sessionId, agentId: input.agentId, cwd: currentWorkDir, workspaceRoot,
        modelId: turn.modelId, wireModel, effort: turn.effort, permissionMode: currentPermMode,
        ...(!turn.resetSession && persistenceId ? { persistence: persistenceId } : {}),
      };
      const ensured = await ensureSession(ctx, turn.resetSession, sig);
      if ('sessionMissing' in ensured) return { sessionMissing: true };
      if (sig?.aborted) return { persistence: ensured.sessionId, externalSessionId: ensured.sessionId, stopReason: 'cancelled' };
      if (wireModel && currentWireModel !== wireModel) {
        try { await ensured.conn.request('session/set_model', { sessionId: ensured.sessionId, modelId: wireModel }, sig); }
        catch (err) { if (!(err instanceof AcpJsonRpcError && err.code === -32601)) throw err; }
        currentWireModel = wireModel;
      }
      return runPrompt(ensured.conn, ensured.sessionId, buildAcpBlocks(turn.prompt, turn.priorContext), 'turn', sig);
    },
    steer: async (steerInput) => {
      if (!activeRun || activeRun.settled || activeRun.operation !== 'turn' || !conn?.isAlive) return { handled: false };
      try {
        await conn.request('session/steer', { sessionId: activeRun.sessionId, prompt: buildAcpBlocks(steerInput.prompt, '') });
        return { handled: true };
      } catch (err) {
        if (err instanceof AcpJsonRpcError && err.code === -32601) return { handled: false };
        throw err;
      }
    },
    compact: async (instruction, sig) => {
      if (!persistenceId) return { unsupported: true };
      const m0 = spec.models[0];
      const wireModel = resolveAcpWireModel({ modelId: m0?.id, wireModel: m0?.wireModel ?? m0?.id, effort: m0?.defaultEffort ?? 'off' }, spec.models);
      const ctx: AcpLaunchContext = { sessionId: input.sessionId, agentId: input.agentId, cwd: currentWorkDir, workspaceRoot, modelId: m0?.id ?? '', wireModel, effort: m0?.defaultEffort ?? 'off', permissionMode: currentPermMode, persistence: persistenceId };
      const ensured = await ensureSession(ctx, false, sig);
      if ('sessionMissing' in ensured || commandsBySession.get(ensured.sessionId) !== true) return { unsupported: true };
      const text = instruction?.trim() ? `/compact ${instruction.trim()}` : '/compact';
      const res = await runPrompt(ensured.conn, ensured.sessionId, [{ type: 'text', text }], 'compact', sig);
      return { ...(res.persistence ? { persistence: res.persistence, externalSessionId: res.persistence } : {}), ...(res.stopReason ? { stopReason: res.stopReason } : {}) } as PluginAgentCompactResult;
    },
    cancel: async () => { if (activeCancel) await activeCancel().catch(() => undefined); },
    close: closeSelf,
  };
}

export function openStandaloneAcpSessionHandle(
  spec: { readonly id: string; readonly models?: readonly PluginAgentModelSpec[]; readonly command: string; readonly args?: readonly string[]; readonly env?: Readonly<Record<string, string>> },
  input: OpenPluginAgentSessionInput,
): IPluginAgentSessionHandle {
  const handleId = `as_${randomUUID()}`;
  const sessionEntry: HostSessionEntry = { handleId, providerId: spec.id, onEvent: input.onEvent, onRequestApproval: input.onRequestApproval, onRequestQuestion: input.onRequestQuestion, closed: false };
  const dummyProc = { closed: false, sessions: new Map([[handleId, sessionEntry]]), acpSessions: new Map() } as unknown as PooledProc;
  const staticLaunch: AcpLaunchSpec = { command: spec.command, ...(spec.args ? { args: [...spec.args] } : {}), ...(spec.env ? { env: { ...spec.env } } : {}) };
  return createHostAcpSessionHandle(
    dummyProc, handleId, input.pluginId,
    { id: spec.id, models: spec.models ?? [], staticLaunch, hasResolveLaunch: false, hasAuthFallback: false, hasOnOutputLine: false, hasOnTurnEnd: false },
    input, sessionEntry, async () => null,
  );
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
  private reconcileQueue: Promise<void> = Promise.resolve();
  private seq = 0;
  private disposed = false;

  constructor(
    @IPluginService private readonly plugins: IPluginService,
    @IEnvironmentService private readonly envResolver: EnvironmentResolver,
    @ref(IPluginUiGovernanceService) private readonly govRef?: LiveRef<IPluginUiGovernanceService>,
    @ref(IFlagService) private readonly flagsRef?: LiveRef<IFlagService>,
    @ref(IPluginRuntimeProviderService) private readonly runtimeProvidersRef?: LiveRef<IPluginRuntimeProviderService>,
    @ref(ISessionManager) private readonly sessionsRef?: LiveRef<ISessionManager>,
    @ref(ISessionIndex) private readonly indexRef?: LiveRef<ISessionIndex>,
    @ref(IProjectService) private readonly projectsRef?: LiveRef<IProjectService>,
  ) {
    super();
    this._register(
      this.plugins.onDidMutate((e) => {
        if (e.mutation.kind === 'disable' || e.mutation.kind === 'remove' || e.mutation.kind === 'update') {
          void this.enqueueReconcile(() => this.stopPlugin(e.mutation.id));
        }
      }),
    );
    this._register(this.plugins.onDidReload((e) => e.waitUntil(this.enqueueReconcile(async () => { await this.stopAll(); await this.reconcileInternal(); }))));
    const bind = <T>(r: LiveRef<T> | undefined, fn: (v: T) => void) => {
      if (r?.current) fn(r.current);
      else if (r) { let ok = false; this._register(r.onDidChange(() => { if (!ok && r.current) { ok = true; fn(r.current); } })); }
    };
    bind(govRef, (g) =>
      this._register(
        g.onDidChange((e) => {
          if (e.kind === 'settings') void this.pushSettingsToRunningPlugin(e.pluginId);
          else if (e.kind === 'remove') void this.enqueueReconcile(() => this.stopPlugin(e.pluginId));
          else if (e.kind === 'install' || e.kind === 'governance') void this.reconcile();
        }),
      ),
    );
    bind(flagsRef, (f) => {
      if (f.onDidChangeFlags) this._register(f.onDidChangeFlags(() => { if (!f.enabled(UI_PLUGINS_FLAG_ID)) void this.enqueueReconcile(() => this.stopAll()); else void this.reconcile(); }));
      if (f.enabled(UI_PLUGINS_FLAG_ID)) void this.reconcile();
    });
    if (!flagsRef && parseBooleanEnv(process.env[UI_PLUGINS_FLAG_ENV]) === true) void this.reconcile();
    this.unitBook.register(() => { this.disposed = true; return this.stopAll(); }, 'plugin-backend-shutdown');
  }

  private isUiPluginsEnabled(): boolean {
    return this.flagsRef?.current ? this.flagsRef.current.enabled(UI_PLUGINS_FLAG_ID) : parseBooleanEnv(process.env[UI_PLUGINS_FLAG_ENV]) === true;
  }

  private enqueueReconcile(work: () => Promise<void>): Promise<void> {
    const next = this.reconcileQueue.then(work, work);
    this.reconcileQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  reconcile(): Promise<void> {
    return this.enqueueReconcile(() => this.reconcileInternal());
  }

  private async reconcileInternal(): Promise<void> {
    if (this.disposed) return;
    if (!this.isUiPluginsEnabled()) { await this.stopAll(); return; }
    let summaries: Awaited<ReturnType<IPluginService['listPlugins']>>;
    try { summaries = await this.plugins.listPlugins(); } catch { return; }

    const eligibleIds = new Set<string>();
    for (const summary of summaries) {
      if (!summary.enabled || summary.state !== 'ok') continue;
      let info: PluginInfo, entry: PluginBackendRuntimeEntry | undefined;
      try {
        [info, entry] = await Promise.all([
          this.plugins.getPluginInfo({ id: summary.id, refreshLocalModifications: false }),
          this.plugins.backendEntry?.(summary.id) ?? Promise.resolve(undefined),
        ]);
      } catch { continue; }
      if (!entry?.enabled) continue;
      const gov = this.govRef?.current;
      const governanceUi = info.manifest?.ui ?? { trustLevel: 'local-process' as const };
      const localTrusted = info.managed === true || (gov ? await gov.isLocalProcessTrusted(info.id, governanceUi, info.trustLevel ?? 'local-process') : true);
      if (!localTrusted) continue;
      const activationEvents = info.manifest?.activationEvents ?? info.manifest?.ui?.activationEvents ?? [];
      const hasOnStartup = activationEvents.includes('onStartup');
      const declaredProvidersScope = (info.manifest?.ui?.permissions?.scopes ?? []).includes('providers:register');
      const hasProvidersScope = info.managed === true ? declaredProvidersScope : gov ? await gov.hasActiveScope(info.id, info.manifest?.ui, 'providers:register') : false;
      if (!hasProvidersScope && !hasOnStartup) continue;

      eligibleIds.add(info.id);
      try {
        await this.acquire(info.id, entry, info);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.plugins.setRuntimeDiagnostics?.(info.id, [{ severity: 'error', message }]);
        await gov?.appendDiagnostic(info.id, { kind: 'runtime-error', message }).catch(() => undefined);
      }
    }

    for (const runningId of Array.from(this.procs.keys())) {
      if (eligibleIds.has(runningId)) continue;
      const entry = await this.plugins.backendEntry?.(runningId).catch(() => undefined);
      if (!entry?.enabled) await this.stopPlugin(runningId);
    }
  }

  private async pushSettingsToRunningPlugin(rawPluginId: string): Promise<void> {
    const pluginId = normalizePluginId(rawPluginId.trim());
    const proc = this.procs.get(pluginId);
    const gov = this.govRef?.current;
    if (!proc || proc.closed || !gov) return;
    try {
      const info = await this.plugins.getPluginInfo({ id: pluginId, refreshLocalModifications: false });
      const settings = await gov.getResolvedSettings(info.id, info.manifest?.ui);
      safeWriteProcStdin(proc, { type: 'host.event', event: 'settings.change', settings: { ...settings } });
    } catch {}
  }

  call(input: CallPluginBackendOptions): Promise<unknown> { return this.invokeBackend(input, false); }
  streamCall(input: StreamPluginBackendOptions): Promise<unknown> { return this.invokeBackend(input, true); }

  async openAgentSession(input: OpenPluginAgentSessionInput): Promise<IPluginAgentSessionHandle> {
    if (this.disposed) throw fail('Server is shutting down');
    if (input.signal?.aborted) throw abortErr(input.signal.reason);
    if (!this.isUiPluginsEnabled()) throw fail('UI plugins experimental flag "ui_plugins" is disabled');
    const pluginId = normalizePluginId(input.pluginId.trim()), providerId = input.providerId.trim();
    const [info, entry] = await Promise.all([
      this.plugins.getPluginInfo({ id: pluginId, refreshLocalModifications: false }),
      this.plugins.backendEntry?.(pluginId) ?? Promise.resolve(undefined),
    ]);
    if (!info.enabled || info.state !== 'ok') throw fail(`Plugin "${pluginId}" is not enabled`);
    if (!entry?.enabled) throw fail(`Backend on plugin "${pluginId}" is disabled until local-process trust is approved`);
    const handle = await this.acquire(pluginId, entry, info);
    if (input.signal?.aborted) throw abortErr(input.signal.reason);

    const handleId = `as_${randomUUID()}`;
    const sessionEntry: HostSessionEntry = {
      handleId, providerId, onEvent: input.onEvent, onRequestApproval: input.onRequestApproval, onRequestQuestion: input.onRequestQuestion, closed: false,
    };
    handle.sessions.set(handleId, sessionEntry);

    const acpSpec = handle.acpSpecs.get(providerId);
    if (acpSpec !== undefined) {
      return createHostAcpSessionHandle(
        handle, handleId, pluginId, acpSpec, input, sessionEntry,
        (kind, payload, sig) => this.rpc(handle, { type: 'acp.callback', providerId, handleId, kind, payload }, `acp.${kind}(${providerId})`, 30_000, sig, { plainError: true }),
      );
    }

    let caps: Record<string, unknown>;
    const initialPersistence = input.persistence ?? input.externalSessionId;
    try {
      const rawCaps = await this.rpc(
        handle,
        {
          type: 'agent.session.open', handleId, providerId, sessionId: input.sessionId, agentId: input.agentId,
          ...(initialPersistence !== undefined ? { persistence: initialPersistence, externalSessionId: initialPersistence } : {}),
        },
        `openSession(${providerId})`, 30_000, input.signal, { plainError: true },
      );
      caps = isRec(rawCaps) ? rawCaps : {};
    } catch (err) {
      handle.sessions.delete(handleId);
      throw err;
    }

    const hasSteer = caps['hasSteer'] === true, hasCompact = caps['hasCompact'] === true, hasCancel = caps['hasCancel'] === true;
    return {
      handleId, pluginId, providerId, hasSteer, hasCompact, hasCancel,
      get isClosed() { return sessionEntry.closed || handle.closed; },
      send: async (turn, signal) => {
        const res = await this.rpc(handle, { type: 'agent.session.send', handleId, turn }, `send(${providerId})`, 0, signal, { plainError: true });
        return (isRec(res) ? res : {}) as PluginAgentTurnResult;
      },
      steer: async (steerInput) => {
        if (!hasSteer || sessionEntry.closed || handle.closed) return { handled: false };
        const res = await this.rpc(handle, { type: 'agent.session.steer', handleId, input: steerInput }, `steer(${providerId})`, 15_000, undefined, { plainError: true });
        return (isRec(res) ? res : { handled: true }) as PluginAgentSteerResult;
      },
      compact: async (instruction, signal) => {
        if (!hasCompact) return { unsupported: true };
        const res = await this.rpc(handle, { type: 'agent.session.compact', handleId, ...(instruction !== undefined ? { instruction } : {}) }, `compact(${providerId})`, 0, signal, { plainError: true });
        return (isRec(res) ? res : {}) as PluginAgentCompactResult;
      },
      cancel: async () => {
        if (!sessionEntry.closed && !handle.closed) await this.rpc(handle, { type: 'agent.session.cancel', handleId }, `cancel(${providerId})`, 5_000, undefined, { plainError: true }).catch(() => undefined);
      },
      close: async () => {
        if (sessionEntry.closed) return;
        sessionEntry.closed = true;
        handle.sessions.delete(handleId);
        if (!handle.closed) await this.rpc(handle, { type: 'agent.session.close', handleId }, `close(${providerId})`, 5_000, undefined, { plainError: true }).catch(() => undefined);
      },
    };
  }

  private async invokeBackend(input: StreamPluginBackendOptions, streaming: boolean): Promise<unknown> {
    if (this.disposed) throw fail('Server is shutting down');
    if (input.signal?.aborted) throw abortErr(input.signal.reason);
    if (!this.isUiPluginsEnabled()) throw fail('UI plugins experimental flag "ui_plugins" is disabled');
    const pluginId = normalizePluginId(input.pluginId.trim()), method = input.method.trim();
    if (!pluginId || !isPubMethod(method)) throw fail(`Invalid backend method "${method}" on plugin "${pluginId}"`);
    const entry = await this.plugins.backendEntry?.(pluginId);
    if (!entry?.enabled) {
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
    return this.rpc(handle, { type: 'call', method, ...(hasArgs ? { args: input.args, hasArgs: true } : {}), ctx: { caller, pluginId, pluginRoot: entry.pluginRoot, ...sCtx } }, method, timeoutMs, input.signal, input);
  }

  async stopPlugin(id: string): Promise<void> {
    const key = normalizePluginId(id);
    await this.inflight.get(key)?.catch(() => undefined);
    const cur = this.procs.get(key);
    if (cur) { this.procs.delete(key); await this.killHandle(cur, `Plugin "${key}" backend stopped`); }
    else this.runtimeProvidersRef?.current?.unregisterPluginProviders(key);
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

  private async acquire(pluginId: string, entry: PluginBackendRuntimeEntry, info?: PluginInfo): Promise<PooledProc> {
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
      const spawned = await this.spawnProc(pluginId, entry, sig, info);
      if (this.disposed) { await this.killHandle(spawned, 'Server is shutting down'); throw fail('Server is shutting down'); }
      this.procs.set(pluginId, spawned);
      return spawned;
    })();
    this.inflight.set(pluginId, task);
    try { return await task; } finally { if (this.inflight.get(pluginId) === task) this.inflight.delete(pluginId); }
  }

  private async closeAcpSessionsByProvider(h: PooledProc, providerId: string): Promise<void> {
    const closers: Promise<void>[] = [];
    for (const [, s] of h.acpSessions) if (s.providerId === providerId) closers.push(s.close().catch(() => undefined));
    if (closers.length > 0) await Promise.allSettled(closers);
  }

  private async handleHostRequest(h: PooledProc, reqId: string, kind: string, payload: unknown, handleId?: string): Promise<void> {
    try {
      let result: unknown = null;
      if (kind === 'getSettings') {
        const gov = this.govRef?.current;
        if (!gov) result = {};
        else {
          const info = await this.plugins.getPluginInfo({ id: h.pluginId, refreshLocalModifications: false });
          result = { ...(await gov.getResolvedSettings(info.id, info.manifest?.ui)) };
        }
      } else if (kind === 'setDiagnostics') {
        const rawItems = isRec(payload) && Array.isArray(payload['items']) ? payload['items'] : [];
        const items: PluginDiagnostic[] = [];
        for (const it of rawItems) {
          if (isRec(it) && (it['severity'] === 'info' || it['severity'] === 'warn' || it['severity'] === 'error') && typeof it['message'] === 'string' && it['message'].trim()) {
            items.push({ severity: it['severity'], message: it['message'].trim() });
          } else throw new Error('Diagnostic item must have severity ("info" | "warn" | "error") and non-empty message');
        }
        this.plugins.setRuntimeDiagnostics?.(h.pluginId, items);
        result = { ok: true };
      } else if (kind === 'agents.register' || kind === 'agents.registerAcp') {
        const svc = this.runtimeProvidersRef?.current;
        if (!svc) throw new Error('Runtime provider service is unavailable');
        const p = isRec(payload) ? payload : {};
        const regRes = await svc.registerProvider(h.pluginId, { id: p['id'], name: p['name'], models: p['models'] } as RegisterPluginAgentInput);
        await this.closeAcpSessionsByProvider(h, regRes.providerId);
        if (kind === 'agents.registerAcp') {
          h.acpSpecs.set(regRes.providerId, {
            id: regRes.providerId,
            models: Array.isArray(p['models']) ? (p['models'] as PluginAgentModelSpec[]) : [],
            ...(isRec(p['staticLaunch']) ? { staticLaunch: p['staticLaunch'] as unknown as AcpLaunchSpec } : {}),
            hasResolveLaunch: p['hasResolveLaunch'] === true,
            hasAuthFallback: p['hasAuthFallback'] === true,
            hasOnOutputLine: p['hasOnOutputLine'] === true,
            hasOnTurnEnd: p['hasOnTurnEnd'] === true,
          });
        } else {
          h.acpSpecs.delete(regRes.providerId);
        }
        result = { providerId: regRes.providerId, modelIds: [...regRes.modelIds] };
      } else if (kind === 'agents.unregister') {
        const svc = this.runtimeProvidersRef?.current;
        const providerId = isRec(payload) && typeof payload['id'] === 'string' ? payload['id'] : '';
        h.acpSpecs.delete(providerId);
        await this.closeAcpSessionsByProvider(h, providerId);
        const removed = svc ? await svc.unregisterProvider(h.pluginId, providerId) : false;
        result = { ok: true, removed };
      } else if (kind === 'session.approval') {
        const se = handleId ? h.sessions.get(handleId) : undefined;
        result = !se || se.closed ? { approved: false, reason: 'Session closed' } : await se.onRequestApproval((isRec(payload) ? payload : { description: 'Approval requested' }) as unknown as BackendApprovalRequest);
      } else if (kind === 'session.question') {
        const se = handleId ? h.sessions.get(handleId) : undefined;
        result = !se || se.closed ? { answers: {}, dismissed: true } : await se.onRequestQuestion((isRec(payload) ? payload : { questions: [] }) as unknown as BackendQuestionRequest);
      } else {
        throw new Error(`Unsupported host request kind "${kind}"`);
      }
      safeWriteProcStdin(h, { type: 'host.response', reqId, ok: true, result });
    } catch (err) {
      safeWriteProcStdin(h, { type: 'host.response', reqId, ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  }

  private async spawnProc(pluginId: string, entry: PluginBackendRuntimeEntry, sig: string, cachedInfo?: PluginInfo): Promise<PooledProc> {
    const lease = await this.envResolver.acquireWhenReady({ environmentId: 'local' }, ['process']);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    Object.assign(env, entry.env);
    let proc: IHostProcess;
    try { proc = lease.track(await lease.environment.process!.spawn(entry.command, entry.args, { cwd: entry.cwd, env })); }
    catch (e) { lease.dispose(); throw fail(`Failed to start backend for "${pluginId}": ${e instanceof Error ? e.message : String(e)}`); }
    const h: PooledProc = { pluginId, sig, lease, proc, pending: new Map(), sessions: new Map(), acpSpecs: new Map(), acpSessions: new Map(), stderrTail: '', closed: false };
    const dec = new StringDecoder('utf8');
    let buf = '';
    const handleControlReq = async (callId: string, reqId: string, kind: string, payload: unknown, w: PendingBackendRpc): Promise<void> => {
      try {
        let result: unknown;
        if (kind === 'approval') result = !w.onRequestApproval ? { approved: false, reason: 'Approval handler unavailable' } : await w.onRequestApproval((isRec(payload) ? payload : { description: 'Approval requested' }) as unknown as BackendApprovalRequest);
        else if (kind === 'question') result = !w.onRequestQuestion ? { answers: {}, dismissed: true } : await w.onRequestQuestion((isRec(payload) ? payload : { questions: [] }) as unknown as BackendQuestionRequest);
        else throw new Error(`Unsupported control request kind "${kind}"`);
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
      if (!isRec(msg)) return;
      if (msg['type'] === 'host.request') {
        const reqId = typeof msg['reqId'] === 'string' ? msg['reqId'] : '', kind = typeof msg['kind'] === 'string' ? msg['kind'] : '';
        if (reqId) void this.handleHostRequest(h, reqId, kind, msg['payload'], typeof msg['handleId'] === 'string' ? msg['handleId'] : undefined);
        return;
      }
      if (msg['type'] === 'agent.session.event') {
        const se = h.sessions.get(typeof msg['handleId'] === 'string' ? msg['handleId'] : '');
        if (se && !se.closed && isRec(msg['event']) && typeof msg['event']['type'] === 'string') {
          try { se.onEvent(msg['event'] as unknown as PluginAgentSessionEvent); } catch {}
        }
        return;
      }
      if (typeof msg['id'] !== 'string' && typeof msg['id'] !== 'number') return;
      const callKey = String(msg['id']), w = h.pending.get(callKey);
      if (!w) return;
      if (msg['type'] === 'event') {
        if (isRec(msg['event']) && typeof msg['event']['type'] === 'string') { try { w.onEvent?.(msg['event'] as unknown as ExternalHarnessStreamEvent); } catch {} }
        return;
      }
      if (msg['type'] === 'control.request') {
        const reqId = typeof msg['reqId'] === 'string' ? msg['reqId'] : '', kind = typeof msg['kind'] === 'string' ? msg['kind'] : '';
        if (reqId) void handleControlReq(callKey, reqId, kind, msg['payload'], w);
        return;
      }
      h.pending.delete(callKey); w.cleanup();
      if (msg['ok'] === true) w.resolve(Object.hasOwn(msg, 'result') ? msg['result'] : null);
      else {
        const errMsg = typeof msg['message'] === 'string' && msg['message'] ? msg['message'] : `Backend call "${w.method}" failed`;
        w.reject(w.plainError ? new Error(errMsg) : fail(errMsg));
      }
    };
    const drain = () => { for (;;) { const i = buf.indexOf('\n'); if (i === -1) break; const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine(l); } };
    const onClose = (exited: boolean) => {
      if (h.closed) return;
      h.closed = true;
      if (this.procs.get(pluginId) === h) this.procs.delete(pluginId);
      for (const [, acp] of Array.from(h.acpSessions)) void acp.close().catch(() => undefined);
      h.acpSessions.clear(); h.acpSpecs.clear();
      for (const se of h.sessions.values()) se.closed = true;
      h.sessions.clear();
      this.runtimeProvidersRef?.current?.unregisterPluginProviders(pluginId);
      buf += dec.end(); drain(); if (buf) { const t = buf; buf = ''; onLine(t); }
      const msg = `Backend process for "${pluginId}" exited${h.stderrTail.trim() ? `: ${h.stderrTail.trim()}` : ''}`;
      for (const [id, w] of Array.from(h.pending)) { h.pending.delete(id); w.cleanup(); w.reject(w.plainError ? new Error(msg) : fail(msg)); }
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
    try {
      const gov = this.govRef?.current;
      const initialSettings = gov && cachedInfo ? { ...(await gov.getResolvedSettings(cachedInfo.id, cachedInfo.manifest?.ui).catch(() => ({}))) } : {};
      await this.rpc(h, { type: 'init', settings: initialSettings }, '__init__', 30_000);
    } catch (e) {
      await this.killHandle(h, 'Startup failed');
      throw e;
    }
    return h;
  }

  private rpc(
    h: PooledProc, frame: Record<string, unknown>, method: string, timeoutMs: number, signal?: AbortSignal,
    hooks?: Pick<StreamPluginBackendOptions, 'onEvent' | 'onRequestApproval' | 'onRequestQuestion'> & { readonly plainError?: boolean },
  ): Promise<unknown> {
    if (h.closed || this.disposed) {
      const msg = `Backend for "${h.pluginId}" is closed`;
      return Promise.reject(hooks?.plainError ? new Error(msg) : fail(msg));
    }
    const id = `r_${++this.seq}`;
    return new Promise((resolve, reject) => {
      let onAbort: (() => void) | undefined;
      const cancel = () => safeWriteProcStdin(h, { type: 'cancel', id });
      const timer = timeoutMs > 0
        ? setTimeout(() => { if (h.pending.delete(id)) { cleanup(); cancel(); const msg = `Backend method "${method}" timed out after ${timeoutMs}ms`; reject(hooks?.plainError ? new Error(msg) : fail(msg)); } }, timeoutMs)
        : undefined;
      timer?.unref?.();
      const cleanup = () => { if (timer !== undefined) clearTimeout(timer); if (onAbort && signal) signal.removeEventListener('abort', onAbort); };
      if (signal) {
        onAbort = () => { if (h.pending.delete(id)) { cleanup(); cancel(); reject(abortErr(signal.reason)); } };
        if (signal.aborted) { cleanup(); reject(abortErr(signal.reason)); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      h.pending.set(id, {
        method, ...(hooks?.plainError ? { plainError: true } : {}), resolve, reject, cleanup,
        ...(hooks?.onEvent !== undefined ? { onEvent: hooks.onEvent } : {}),
        ...(hooks?.onRequestApproval !== undefined ? { onRequestApproval: hooks.onRequestApproval } : {}),
        ...(hooks?.onRequestQuestion !== undefined ? { onRequestQuestion: hooks.onRequestQuestion } : {}),
      });
      safeWriteProcStdin(h, { id, ...frame }, (err) => { if (h.pending.delete(id)) { cleanup(); reject(hooks?.plainError ? new Error(err.message) : err); } });
    });
  }

  private killHandle(h: PooledProc, reason: string): Promise<void> {
    if (h.stopping) return h.stopping;
    const hadOpenSessions = (h.sessions.size > 0 || h.acpSessions.size > 0) && !h.closed;
    const task = (async () => {
      if (h.acpSessions.size > 0) {
        await Promise.allSettled(Array.from(h.acpSessions.values()).map((s) => s.close().catch(() => undefined)));
        h.acpSessions.clear();
      }
      h.acpSpecs.clear();
      if (hadOpenSessions) await this.rpc(h, { type: 'shutdown' }, '__shutdown__', 1_500).catch(() => undefined);
      h.closed = true;
      for (const se of h.sessions.values()) se.closed = true;
      h.sessions.clear();
      this.runtimeProvidersRef?.current?.unregisterPluginProviders(h.pluginId);
      for (const [id, w] of Array.from(h.pending)) { h.pending.delete(id); w.cleanup(); w.reject(w.plainError ? new Error(reason) : fail(reason)); }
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
