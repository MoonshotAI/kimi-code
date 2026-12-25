import { createHash } from 'node:crypto';

import type { Message } from '@moonshot-ai/core/llm/message';
import { emptyUsage, type TokenUsage } from '@moonshot-ai/core/llm/usage';

import { abortError } from '#/_base/utils/abort';
import { isPlainRecord } from '#/_base/utils/canonical-args';
import type { ExternalHarnessStreamEvent } from '#/features/plugin/app/pluginBackendService';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import type { AcpToolCallContent, AcpToolCallLocation } from './acpStdioClient';

export interface ExternalToolState {
  readonly loopToolCallId: string;
  readonly rawToolCallId: string;
  readonly turnId: number;
  toolName: string;
  title: string;
  kind: string;
  rawInput: unknown;
  locations: readonly AcpToolCallLocation[];
  contents: readonly AcpToolCallContent[];
  diff?: { readonly path: string; readonly oldText?: string; readonly newText: string };
  outputText: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  settled: boolean;
  readonly waiters: Array<() => void>;
}

export type ExternalStepQueueItem =
  | { readonly kind: 'thought'; readonly text: string }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'tool_call'; readonly state: ExternalToolState }
  | { readonly kind: 'prompt_done'; readonly stopReason?: string; readonly usage?: TokenUsage }
  | { readonly kind: 'prompt_error'; readonly error: Error };

export interface ExternalHarnessRunQueue {
  readonly turnId: number;
  readonly queue: ExternalStepQueueItem[];
  readonly toolByRawId: Map<string, ExternalToolState>;
  readonly wakeWaiters: Array<() => void>;
  readonly turnAbortController: AbortController;
  usage: TokenUsage;
  cancelSent: boolean;
  promptFinished: boolean;
  promptOutcomePromise: Promise<void>;
}

export interface ExternalSessionSyncState {
  readonly syncedFingerprints: readonly string[];
  readonly forceReset?: boolean;
}

export interface ExternalSessionSyncPlan {
  readonly resetSession: boolean;
  readonly priorContextText: string;
  readonly promptMessages: readonly Message[];
}

const KIND_TO_TOOL_NAME: Readonly<Record<string, string>> = {
  read: 'Read', edit: 'Edit', delete: 'Edit', move: 'Edit', search: 'Grep', execute: 'Bash', fetch: 'FetchURL',
};

export function wakeAllWaiters(waiters: Array<() => void>): void {
  for (const wake of waiters.splice(0, waiters.length)) wake();
}

export function waitForSignalOrWake(
  waiters: Array<() => void>,
  isDone: () => boolean,
  signal?: AbortSignal,
  rejectOnAbort = false,
): Promise<void> {
  if (isDone()) return Promise.resolve();
  const toAbortErr = (): Error => (signal?.reason instanceof Error ? signal.reason : abortError('Aborted'));
  if (signal?.aborted) return rejectOnAbort ? Promise.reject(toAbortErr()) : Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort);
      const idx = waiters.indexOf(onWake);
      if (idx >= 0) waiters.splice(idx, 1);
    };
    const onWake = (): void => { if (isDone()) { cleanup(); resolve(); } };
    const onAbort = (): void => { cleanup(); if (rejectOnAbort) reject(toAbortErr()); else resolve(); };
    waiters.push(onWake);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function sanitizeExternalToolName(explicitName: string | undefined, title: string | undefined, kind: string | undefined): string {
  const cleanExplicit = explicitName?.trim();
  if (cleanExplicit && /^[A-Za-z0-9_.:-]+$/.test(cleanExplicit)) return cleanExplicit;
  const token = title?.trim().split(/\s+/)[0];
  if (token && /^[A-Za-z0-9_.:-]+$/.test(token)) return token;
  return KIND_TO_TOOL_NAME[kind ?? ''] ?? 'acp_tool';
}

function extractStringField(input: unknown, keys: readonly string[]): string | undefined {
  if (!isPlainRecord(input)) return undefined;
  for (const key of keys) {
    const val = input[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

export function buildExternalToolDisplay(state: {
  readonly title: string;
  readonly kind: string;
  readonly rawInput: unknown;
  readonly locations: readonly AcpToolCallLocation[];
  readonly contents: readonly AcpToolCallContent[];
  readonly diff?: { readonly path: string; readonly oldText?: string; readonly newText: string };
}): ToolInputDisplay {
  if (state.diff !== undefined) {
    return { kind: 'diff', path: state.diff.path, before: state.diff.oldText ?? '', after: state.diff.newText };
  }
  for (const item of state.contents) {
    if (item.type === 'diff' && typeof item.path === 'string' && typeof item.newText === 'string') {
      return { kind: 'diff', path: item.path, before: typeof item.oldText === 'string' ? item.oldText : '', after: item.newText };
    }
  }
  const cmd = extractStringField(state.rawInput, ['command', 'cmd']);
  if (state.kind === 'execute' || cmd !== undefined) {
    const cwd = extractStringField(state.rawInput, ['cwd', 'workdir']);
    return { kind: 'command', command: cmd ?? (state.title.trim() || 'command'), ...(cwd !== undefined ? { cwd } : {}) };
  }
  const filePath = state.locations[0]?.path ?? extractStringField(state.rawInput, ['path', 'file_path', 'filePath']);
  if (filePath !== undefined && (state.kind === 'read' || state.kind === 'edit' || state.kind === 'delete')) {
    return { kind: 'file_io', operation: state.kind === 'read' ? 'read' : 'write', path: filePath };
  }
  return { kind: 'generic', summary: state.title.trim() || 'External Tool', ...(state.rawInput !== undefined ? { detail: state.rawInput } : {}) };
}

export function createExternalRunQueue(turnId: number): ExternalHarnessRunQueue {
  return {
    turnId,
    queue: [],
    toolByRawId: new Map(),
    wakeWaiters: [],
    turnAbortController: new AbortController(),
    usage: emptyUsage(),
    cancelSent: false,
    promptFinished: false,
    promptOutcomePromise: Promise.resolve(),
  };
}

export function pushExternalRunItem(run: ExternalHarnessRunQueue, item: ExternalStepQueueItem): void {
  run.queue.push(item);
  wakeAllWaiters(run.wakeWaiters);
}

export function settleAllExternalTools(
  run: ExternalHarnessRunQueue,
  terminalStatus: 'completed' | 'failed' = 'completed',
): void {
  for (const state of run.toolByRawId.values()) {
    if (!state.settled) {
      if (state.status !== 'failed') state.status = terminalStatus;
      state.settled = true;
      wakeAllWaiters(state.waiters);
    }
  }
}

export function applyStreamEventToRunQueue(
  run: ExternalHarnessRunQueue,
  event: ExternalHarnessStreamEvent,
  registerToolState: (state: ExternalToolState) => void,
  onRunningToolOutputChanged: (state: ExternalToolState) => void,
): void {
  if (run.promptFinished) return;
  if (event.type === 'thought_delta') {
    if (event.text) pushExternalRunItem(run, { kind: 'thought', text: event.text });
    return;
  }
  if (event.type === 'text_delta') {
    if (event.text) pushExternalRunItem(run, { kind: 'text', text: event.text });
    return;
  }
  if (event.type === 'usage') {
    run.usage = {
      inputOther: event.inputTokens ?? run.usage.inputOther,
      output: event.outputTokens ?? run.usage.output,
      inputCacheRead: event.cachedReadTokens ?? run.usage.inputCacheRead,
      inputCacheCreation: event.cachedWriteTokens ?? run.usage.inputCacheCreation,
    };
    return;
  }
  const rawId = event.toolCallId;
  if (!rawId) return;
  let state = run.toolByRawId.get(rawId);
  const isNew = state === undefined;
  if (state === undefined) {
    const rawKind = event.type === 'tool_start' && event.kind ? event.kind : 'other';
    const rawTitle = (event.type === 'tool_start' || event.type === 'tool_update') && event.title ? event.title : '';
    const explicitName = event.type === 'tool_start' ? event.toolName : undefined;
    state = {
      loopToolCallId: `acp_${run.turnId}_${rawId}`,
      rawToolCallId: rawId,
      turnId: run.turnId,
      toolName: sanitizeExternalToolName(explicitName, rawTitle, rawKind),
      title: rawTitle,
      kind: rawKind,
      rawInput: event.type === 'tool_start' ? event.input : undefined,
      locations: event.type === 'tool_start' && event.locations ? event.locations : [],
      contents: [],
      outputText: '',
      status: 'in_progress',
      settled: false,
      waiters: [],
    };
    run.toolByRawId.set(rawId, state);
    registerToolState(state);
  } else {
    if ((event.type === 'tool_start' || event.type === 'tool_update') && event.title) state.title = event.title;
    if (event.type === 'tool_start') {
      if (event.kind) state.kind = event.kind;
      if (event.input !== undefined) state.rawInput = event.input;
      if (event.locations && event.locations.length > 0) state.locations = event.locations;
      if (event.toolName) state.toolName = sanitizeExternalToolName(event.toolName, state.title, state.kind);
    }
  }
  if (event.type === 'tool_update' && event.diff !== undefined) state.diff = event.diff;

  let outputChanged = false;
  if ((event.type === 'tool_update' || event.type === 'tool_end') && typeof event.outputText === 'string' && event.outputText.length > 0 && event.outputText !== state.outputText) {
    state.outputText = event.outputText;
    outputChanged = true;
  }
  if (event.type === 'tool_update' && event.status !== undefined) state.status = event.status;
  if (event.type === 'tool_end') {
    state.status = event.isError === true || event.status === 'failed' ? 'failed' : 'completed';
  }

  if (isNew) {
    pushExternalRunItem(run, { kind: 'tool_call', state });
  } else if (outputChanged && !state.settled) {
    onRunningToolOutputChanged(state);
  }

  if (!state.settled && (state.status === 'completed' || state.status === 'failed')) {
    state.settled = true;
    wakeAllWaiters(state.waiters);
  }
}

const SYSTEM_REMINDER_ONLY_RE = /^\s*<system-reminder>[\s\S]*<\/system-reminder>\s*$/;

export function isInjectedUserMessage(msg: Message): boolean {
  if (msg.role !== 'user') return false;
  const origin =
    (msg as { readonly origin?: { readonly kind?: string } }).origin ??
    (msg.attributes?.origin as { readonly kind?: string } | undefined);
  if (origin?.kind === 'injection') return true;
  return (
    msg.content.length > 0 &&
    msg.content.every((part) => part.type === 'text' && SYSTEM_REMINDER_ONLY_RE.test(part.text))
  );
}

export function fingerprintMessage(msg: Message): string {
  const hash = createHash('sha1');
  hash.update(msg.role);
  hash.update('\0');
  hash.update(msg.role === 'tool' ? (msg.toolCallId ?? '') : '');
  hash.update('\0');
  if (msg.role === 'assistant') {
    for (const tc of msg.toolCalls ?? []) {
      hash.update(`${tc.id}:${tc.name}:${tc.arguments ?? ''}\0`);
    }
  }
  for (const part of msg.content) {
    if (part.type === 'text') hash.update(`t:${part.text}\0`);
    else if (part.type === 'think') hash.update(`k:${part.think}\0`);
    else if (part.type === 'image_url') {
      hash.update('i:');
      hash.update(part.imageUrl.url);
      hash.update('\0');
    } else hash.update(`${part.type}\0`);
  }
  return hash.digest('hex').slice(0, 16);
}

function summarizeMessageForPriorContext(msg: Message, maxToolChars = 1200): string {
  if (isInjectedUserMessage(msg)) return '';
  const texts: string[] = [];
  for (const part of msg.content) {
    if (part.type === 'text' && part.text.trim()) texts.push(part.text.trim());
  }
  if (msg.role === 'user') {
    return texts.length > 0 ? `[User]\n${texts.join('\n')}` : '';
  }
  if (msg.role === 'assistant') {
    const chunks: string[] = [];
    if (texts.length > 0) chunks.push(texts.join('\n'));
    for (const tc of msg.toolCalls ?? []) {
      const argPreview = (tc.arguments ?? '').slice(0, 240);
      chunks.push(`[Tool Call: ${tc.name}(${argPreview})]`);
    }
    return chunks.length > 0 ? `[Assistant]\n${chunks.join('\n')}` : '';
  }
  if (msg.role === 'tool') {
    const raw = texts.join('\n');
    if (!raw) return '';
    const clipped = raw.length > maxToolChars ? `${raw.slice(0, maxToolChars)}…[truncated]` : raw;
    return `[Tool Result]\n${clipped}`;
  }
  return texts.length > 0 ? `[${msg.role}]\n${texts.join('\n')}` : '';
}

export function formatMessagesAsPriorContext(messages: readonly Message[]): string {
  const lines = messages.map((m) => summarizeMessageForPriorContext(m)).filter((s) => s.length > 0);
  if (lines.length === 0) return '';
  return `<prior_conversation_context>\nThe following conversation turns occurred earlier in this session (or were summarized via context compaction). Use them as context for the user's latest message:\n\n${lines.join('\n\n')}\n</prior_conversation_context>`;
}

export function computeExternalSessionSyncPlan(
  messages: readonly Message[],
  prev: ExternalSessionSyncState,
): ExternalSessionSyncPlan {
  const nextFingerprints = messages.map(fingerprintMessage);
  const prevLen = prev.syncedFingerprints.length;

  const splitLastRealUser = (): { readonly prior: readonly Message[]; readonly promptMessages: readonly Message[] } => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i]!;
      if (m.role === 'user' && !isInjectedUserMessage(m)) {
        return { prior: messages.slice(0, i), promptMessages: [m] };
      }
    }
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]!.role === 'user') {
        return { prior: messages.slice(0, i), promptMessages: [messages[i]!] };
      }
    }
    return { prior: [], promptMessages: [] };
  };

  let prefixMismatch = prev.forceReset === true;
  if (!prefixMismatch && prevLen > 0) {
    if (messages.length < prevLen) {
      prefixMismatch = true;
    } else {
      for (let i = 0; i < prevLen; i += 1) {
        if (nextFingerprints[i] !== prev.syncedFingerprints[i]) {
          prefixMismatch = true;
          break;
        }
      }
    }
  }

  if (prefixMismatch) {
    const { prior, promptMessages } = splitLastRealUser();
    return { resetSession: true, priorContextText: formatMessagesAsPriorContext(prior), promptMessages };
  }

  if (prevLen === 0) {
    const { prior, promptMessages } = splitLastRealUser();
    return { resetSession: false, priorContextText: formatMessagesAsPriorContext(prior), promptMessages };
  }

  const tail = messages.slice(prevLen);
  if (!tail.some((m) => m.role !== 'user')) {
    const realUsers = tail.filter((m) => !isInjectedUserMessage(m));
    if (realUsers.length === 0) {
      const { prior, promptMessages } = splitLastRealUser();
      return { resetSession: true, priorContextText: formatMessagesAsPriorContext(prior), promptMessages };
    }
    return { resetSession: false, priorContextText: '', promptMessages: realUsers };
  }

  let trailingUserStart = messages.length;
  while (trailingUserStart > prevLen && messages[trailingUserStart - 1]?.role === 'user') {
    trailingUserStart -= 1;
  }
  const trailingRealUsers = messages.slice(trailingUserStart).filter((m) => !isInjectedUserMessage(m));
  return {
    resetSession: false,
    priorContextText: formatMessagesAsPriorContext(messages.slice(prevLen, trailingUserStart)),
    promptMessages: trailingRealUsers.length > 0 ? trailingRealUsers : splitLastRealUser().promptMessages,
  };
}
