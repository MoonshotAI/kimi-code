import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { open, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  client,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type AnyMessage,
  type AuthMethod,
  type AuthMethodTerminal,
  type ClientConnection,
  type ContentBlock,
  type CreateTerminalRequest,
  type JsonRpcId,
  type McpServer,
  type NewSessionResponse,
  type PermissionOption,
  type ReadTextFileRequest,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionConfigSelectOption,
  type SessionInfo,
  type SessionNotification,
  type SessionUpdate,
  type StopReason,
  type TerminalExitStatus,
  type TerminalOutputResponse,
  type ToolCallUpdate,
  type WriteTextFileRequest,
} from '@agentclientprotocol/sdk';
import { killProcessTree, kimiCliCommand, kimiCliEnv, TestProcess, TIMEOUTS, until, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { FAKE_PROVIDER_DEFAULTS, type ModelRequest } from '@moonshot-ai/testkit/model';

import type { DriverEvidence } from '../support/record-data';
import { recordMode, REPLAY_TYPES, WireRecorder, type Recording } from '../support/replay';
import { turnsProblem, type Said, type ShownConversation, type ShownEntry, type ShownMessage, type ShownTurn } from '../support/shown-turns';
import { quote, TOOL_STATUS_WORDS } from '../support/steps';
import {
  APPROVAL_PENDING,
  APPROVAL_SUBAGENT,
  PLAN_REVIEW_PENDING,
  describeApproval,
  describeTodos,
  describeTool,
  firstPromptOf,
  namesFile,
  PERMISSION_MODE_NAMES,
  QUESTION_PENDING,
  UnexpectedTranscriptText,
  waitOutcome,
  wantedOutput,
  describeChanges,
  missingChanges,
  wrongSubagent,
  type ApprovalExpectation,
  type Control,
  type ChangedLines,
  type ApproveOptions,
  type Diagnostic,
  type EditorTask,
  type Frame,
  type KimiAccount,
  type SignInEnding,
  type PermissionMode,
  type PlanModeState,
  type ReopenState,
  type RetryingOptions,
  type SurfaceDriver,
  type SwitchOptions,
  StartupFailure,
  type EditorMcpServer,
  type SurfaceLaunch,
  type TargetedToolExpectation,
  type TodoItem,
  type TodoStatus,
  type ToolExpectation,
  type ToolStatus,
  type WaitOutcome,
} from '../support/verbs';
import { mismatch, ObservedMismatch, sameRows } from './observation';
import { editorServedFile, openCards, type WireEvent } from './acp-evidence';
import { productEnv } from './environment';
import { offlineStubs } from './offline';
import { sessionMismatch } from './session-list';
import { loadSignInPage, standInBrowser, type StandInBrowser } from './system-browser';

const DEFAULT_WINDOW = FAKE_PROVIDER_DEFAULTS.maxContextSize;

const IMAGE_TYPES: Readonly<Record<string, string>> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const EDITOR_NAME = 'e2e-editor';
const NEVER_ASKS_BEFORE_A_SWITCH = 'kimi acp changes the model and the thinking effort an editor sets without asking.';
const HISTORY_UPDATES: ReadonlySet<SessionUpdate['sessionUpdate']> = new Set(['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update']);
const WIRE_LOG_LINES = 4000;
const RECENT_WIRE_LINES = 20;
const LONGEST_FRAME_LINE = 300;
const UTF8_CONTINUATION_MASK = 0xc0;
const UTF8_CONTINUATION_BITS = 0x80;

const STEERING_METHOD = '_session/steering';
const APPROVE_ONCE = 'approve_once';
const APPROVE_ALWAYS = 'approve_always';
const REJECT = 'reject';
const PERMISSION_OPTIONS: Readonly<Record<string, string>> = {
  [APPROVE_ONCE]: 'allow_once',
  [APPROVE_ALWAYS]: 'allow_always',
  [REJECT]: 'reject_once',
};
const SESSION_MODES: Readonly<Record<PermissionMode, string>> = { manual: 'default', yolo: 'yolo', auto: 'auto' };
const PLAN_MODE = 'plan';
const ACP_TODO_STATUS: { readonly [S in TodoStatus]: string } = { pending: 'pending', in_progress: 'in_progress', done: 'completed' };
const QUESTION_TOOL = 'AskUserQuestion';
const PLAN_REVIEW_TOOL = 'ExitPlanMode';
const PLAN_APPROVE = { optionId: 'plan_approve', name: 'Approve', kind: 'allow_once' } as const;
const PLAN_APPROACH = /^plan_opt_\d+$/;
const PLAN_REJECTIONS = [
  { optionId: 'plan_revise', name: 'Revise', kind: 'reject_once' },
  { optionId: 'plan_reject_and_exit', name: 'Reject and Exit', kind: 'reject_once' },
] as const;
const PLAN_REJECT_AND_EXIT = 'plan_reject_and_exit';
const QUESTION_OPTION = /^q0_opt_\d+$/;
const QUESTION_SKIP = { optionId: 'q0_skip', name: 'Skip', kind: 'reject_once' } as const;
const REJECTION_NOTICE = 'was not run because the user rejected the approval request';
const INVALID_REQUEST = -32600;
const INVALID_PARAMS = -32602;
const RESOURCE_NOT_FOUND = -32002;
const AUTH_REQUIRED = -32000;
const TERMINAL_SIGN_IN = 'kimi acp --login';

const COMPACT_COMMAND = '/compact';
const COMPACTION_DONE = 'Compaction completed.';
const COMPACTION_FAILURES = ['Compaction cancelled.', 'Compaction failed:'];
const SKILL_COMMAND = 'skill:';

const MODEL_OPTION = 'model';
const THINKING_OPTION = 'thought_level';

const SESSION_METHODS = [methods.client.session.update, methods.client.session.requestPermission];

const EDITOR_CAPABILITY_METHODS = [
  methods.client.elicitation.create,
  methods.client.fs.readTextFile,
  methods.client.fs.writeTextFile,
  methods.client.terminal.create,
  methods.client.terminal.output,
  methods.client.terminal.waitForExit,
  methods.client.terminal.kill,
  methods.client.terminal.release,
];

interface Turn {
  readonly prompt: string;
  readonly updates: number;
  readonly timeline: number;
  requestId?: JsonRpcId;
  responseAt?: number;
  stopReason: StopReason | undefined;
  rejection: unknown;
  done: boolean;
}

interface PendingPermission {
  readonly params: RequestPermissionRequest;
  readonly requestId: JsonRpcId;
  readonly form?: QuestionForm;
  answer(response: RequestPermissionResponse): void;
}

interface QuestionForm {
  readonly message: string;
  readonly fields: readonly { readonly key: string; readonly several: boolean; readonly textKey: string; readonly choices: readonly { readonly value: string; readonly title: string }[] }[];
  submit(response: CreateElicitationResponse): void;
}

interface Terminal {
  readonly command: string | undefined;
  readonly log: string;
  readonly limit: number | undefined;
  readonly pid: number;
  readonly exited: Promise<TerminalExitStatus>;
  exit: TerminalExitStatus | undefined;
}

interface ToolView {
  readonly id: string;
  readonly terminals: string[];
  embedded: readonly string[];
  name: string;
  status: ToolStatus | undefined;
  path: string | undefined;
  command: string | undefined;
  backgroundPrompt?: string;
  questions: readonly string[];
  shownText: string;
}

type Entry = { readonly kind: 'reply'; text: string } | { readonly kind: 'tool'; readonly id: string };

function reasonOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : JSON.stringify(error);
}

function property(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value ? (value as Record<string, unknown>)[key] : undefined;
}

function cardStage(update: unknown): WireEvent['stage'] {
  const input = property(update, 'rawInput');
  if (property(update, 'kind') === 'execute' && property(input, 'run_in_background') === true && typeof property(input, 'command') === 'string') return 'background';
  if (input !== undefined && input !== null) return 'started';
  if (property(update, 'sessionUpdate') === 'tool_call' && property(update, 'status') === 'pending') return 'arguments';
  return undefined;
}

function toolsOf(updates: readonly SessionUpdate[]): ToolView[] {
  const tools = new Map<string, ToolView>();
  for (const update of updates) {
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') continue;
    const tool = tools.get(update.toolCallId) ?? {
      id: update.toolCallId,
      terminals: [],
      embedded: [],
      name: update.sessionUpdate === 'tool_call' ? update.title : '',
      status: update.sessionUpdate === 'tool_call' ? 'running' : undefined,
      path: undefined,
      command: undefined,
      questions: [],
      shownText: '',
    };
    tools.set(update.toolCallId, tool);
    const location = update.locations?.[0]?.path;
    if (location !== undefined) tool.path = location;
    const command = property(update.rawInput, 'command');
    if (typeof command === 'string') tool.command = command;
    const prompt = property(update.rawInput, 'prompt');
    if (typeof prompt === 'string' && property(update.rawInput, 'run_in_background') === true) tool.backgroundPrompt = prompt;
    const questions = questionsOf(update.rawInput);
    if (questions.length > 0) tool.questions = questions;
    const parts = update.content ?? [];
    const terminals = parts.flatMap((part) => (part.type === 'terminal' ? [part.terminalId] : []));
    for (const terminal of terminals) {
      if (!tool.terminals.includes(terminal)) tool.terminals.push(terminal);
    }
    if (update.content !== undefined && update.content !== null) tool.embedded = terminals;
    const text = parts.map((part) => (part.type === 'content' && part.content.type === 'text' ? part.content.text : '')).join('\n');
    if (update.content !== undefined && update.content !== null) tool.shownText = text;
    if (update.status === 'completed') tool.status = 'done';
    if (update.status === 'failed') tool.status = text.includes(REJECTION_NOTICE) ? 'rejected' : 'failed';
  }
  return [...tools.values()];
}

function questionsOf(rawInput: unknown): string[] {
  const questions = property(rawInput, 'questions');
  if (!Array.isArray(questions)) return [];
  return questions.flatMap((question: unknown) => {
    const text = property(question, 'question');
    return typeof text === 'string' ? [text] : [];
  });
}

function questionForm(params: CreateElicitationRequest): Pick<QuestionForm, 'message' | 'fields'> & { readonly sessionId: string; readonly toolCallId: string } {
  const { sessionId, toolCallId } = params as { sessionId?: unknown; toolCallId?: unknown };
  if (params.mode !== 'form' || typeof sessionId !== 'string' || typeof toolCallId !== 'string') {
    throw new Error(`The editor can show only a form for a tool call in a session, but got ${JSON.stringify(params)}.`);
  }
  const { requestedSchema, message } = params as { requestedSchema: { properties?: Record<string, unknown> }; message: string };
  const properties = requestedSchema.properties ?? {};
  const isText = (key: string): boolean => key.endsWith('_other') && property(properties[key], 'type') === 'string' && property(properties[key], 'oneOf') === undefined;
  const fields = Object.entries(properties).filter(([key]) => !isText(key)).map(([key, schema]) => {
    const several = property(schema, 'type') === 'array';
    const offered: unknown = several ? property(property(schema, 'items'), 'anyOf') : property(schema, 'oneOf');
    const choices = (Array.isArray(offered) ? offered : []).map((choice: unknown) => ({ value: String(property(choice, 'const')), title: String(property(choice, 'title')) }));
    const textKey = `${key}_other`;
    if (!isText(textKey)) throw new Error(`The form has no field to type an own answer to ${key}: ${JSON.stringify(requestedSchema)}.`);
    return { key, several, textKey, choices };
  });
  if (fields.length === 0 || fields.some(({ choices }) => choices.length === 0)) throw new Error(`The editor got a form with nothing to pick: ${JSON.stringify(requestedSchema)}.`);
  return { sessionId, toolCallId, message, fields };
}

function isPickedOptions(answers: readonly (readonly string[])[] | Readonly<Record<string, string>>): answers is readonly (readonly string[])[] {
  return Array.isArray(answers);
}

function filledForm({ fields }: QuestionForm, answers: readonly (readonly string[])[] | Readonly<Record<string, string>> | undefined): CreateElicitationResponse {
  if (answers === undefined || fields.length === 0) return { action: 'cancel' };
  if (!isPickedOptions(answers)) return { action: 'accept', content: { ...answers } };
  const content = answers.flatMap((picked, index) => {
    const field = fields[index];
    if (field === undefined) return [];
    const values = field.choices.filter(({ title }) => picked.includes(title)).map(({ value }) => value);
    return [[field.key, field.several ? values : (values[0] ?? '')] as const];
  });
  return { action: 'accept', content: Object.fromEntries(content) };
}

function asksQuestion(pending: PendingPermission): boolean {
  return pending.params.toolCall.title === QUESTION_TOOL;
}

function reviewsPlan(pending: PendingPermission): boolean {
  return pending.params.toolCall.title === PLAN_REVIEW_TOOL;
}

function planApproaches(pending: PendingPermission): readonly PermissionOption[] {
  return pending.params.options.filter((option) => PLAN_APPROACH.test(option.optionId));
}

function planOptionsShaped(options: readonly PermissionOption[]): boolean {
  const rejections = options.slice(-PLAN_REJECTIONS.length);
  const approvals = options.slice(0, -PLAN_REJECTIONS.length);
  const approves =
    approvals.length === 1
      ? approvals[0]?.optionId === PLAN_APPROVE.optionId && approvals[0].name === PLAN_APPROVE.name && approvals[0].kind === PLAN_APPROVE.kind
      : approvals.length >= 2 && approvals.every((option, index) => option.optionId === `plan_opt_${index}` && option.kind === 'allow_once');
  return approves && PLAN_REJECTIONS.every((wanted, index) => rejections[index]?.optionId === wanted.optionId && rejections[index].name === wanted.name && rejections[index].kind === wanted.kind);
}

function toolCallText(pending: PendingPermission): string {
  return (pending.params.toolCall.content ?? []).flatMap((item) => (item.type === 'content' && item.content.type === 'text' ? [item.content.text] : [])).join('\n');
}

function squashed(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

function entriesOf(updates: readonly SessionUpdate[]): Entry[] {
  const entries: Entry[] = [];
  let reply: { readonly kind: 'reply'; text: string } | undefined;
  for (const update of updates) {
    if (update.sessionUpdate === 'agent_message_chunk') {
      if (reply === undefined) {
        reply = { kind: 'reply', text: '' };
        entries.push(reply);
      }
      reply.text += update.content.type === 'text' ? update.content.text : '';
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'agent_thought_chunk' || update.sessionUpdate === 'user_message_chunk') {
      reply = undefined;
      const id = update.sessionUpdate === 'tool_call' ? update.toolCallId : undefined;
      if (id !== undefined && !entries.some((entry) => entry.kind === 'tool' && entry.id === id)) entries.push({ kind: 'tool', id });
    }
  }
  return entries;
}

const WAIT_STATUS = 'output_status: ';
const ACP_WAIT_STATUS: { readonly [O in WaitOutcome]: string } = { finished: 'completed', interrupted: 'interrupted', 'timed out': 'timed_out' };

export function repliesOf(updates: readonly SessionUpdate[]): string[] {
  return entriesOf(updates).flatMap((entry) => (entry.kind === 'reply' ? [entry.text] : []));
}

type TaskEvidence = Pick<ModelRequest, 'view' | 'userTextsSinceReply'>;

function startedTask(text: string): string | undefined {
  return /^status: running$/m.test(text) ? /^task_id: (\S+)$/m.exec(text)?.[1] : undefined;
}

// Loading a conversation renumbers the turns but preserves the original call ID.
const originalCallId = (tool: ToolView): string => tool.id.replace(/^(?:replayed:)?\d+:/, '');
const agentId = (text: string): string | undefined => /^agent_id: (\S+)$/m.exec(text)?.[1];

// A live background card follows the task. Loading the session replays the
// launch receipt. Match the two only with evidence from the model's requests.
function backgroundTasks(requests: readonly TaskEvidence[]) {
  const launches = new Map<string, { id: string; target: string; agent: string | undefined } | null>();
  const outcomes = new Map<string, { status: 'done' | 'failed'; agent: string | undefined }>();
  for (const { view, userTextsSinceReply } of requests) {
    for (const text of userTextsSinceReply) {
      const [header, id, outcome] = /^<notification id="task:([^"]+):(completed|killed|failed|timed_out)" [^>\n]*>/m.exec(text) ?? [];
      if (id && header?.includes('source_kind="background_task"') && header.includes(`source_id="${id}"`)) {
        const agent = / agent_id="([^"]+)"/.exec(header)?.[1];
        outcomes.set(id, { status: outcome === 'completed' ? 'done' : 'failed', agent });
      }
    }
    for (const result of view.messages) {
      if (result.role !== 'tool' || !result.callId) continue;
      const id = startedTask(result.text);
      if (!id) continue;
      const [call, duplicate] = view.messages.flatMap((message) => message.calls).filter((candidate) => candidate.id === result.callId);
      if ((call?.name !== 'Bash' && call?.name !== 'Agent') || duplicate) continue;
      let input: unknown;
      try {
        input = JSON.parse(call.arguments);
      } catch {
        continue;
      }
      const target = property(input, call.name === 'Agent' ? 'prompt' : 'command');
      if (typeof target !== 'string' || property(input, 'run_in_background') !== true) continue;
      const agent = call.name === 'Agent' ? agentId(result.text) : undefined;
      if (call.name === 'Agent' && !agent) continue;
      // Later model requests repeat earlier receipts. Conflicting receipts prove no identity.
      const known = launches.get(call.id);
      if (known === undefined) launches.set(call.id, { id, target, agent });
      else if (known?.id !== id || known.target !== target || known.agent !== agent) launches.set(call.id, null);
    }
  }
  return (tool: ToolView, live: boolean): string | undefined => {
    const callId = originalCallId(tool);
    const launch = launches.get(callId);
    if (!launch) return undefined;
    const { id, target, agent } = launch;
    const outcome = outcomes.get(id);
    if (agent) {
      if (tool.name !== 'Agent' || tool.backgroundPrompt !== target) return undefined;
      if (live) {
        if (tool.status !== (outcome?.status ?? 'running')) return undefined;
        if (outcome && (outcome.agent !== agent || agentId(tool.shownText) !== agent)) return undefined;
      } else if (tool.status !== 'done' || startedTask(tool.shownText) !== id || agentId(tool.shownText) !== agent) return undefined;
      return `Agent ${callId} ${agent} ${id}`;
    }
    if (tool.name !== 'Bash' || target !== tool.command || !outcome) return undefined;
    if (live) return tool.status === outcome.status ? id : undefined;
    return tool.status === 'done' && startedTask(tool.shownText) === id ? id : undefined;
  };
}

function hasToolInput(update: SessionUpdate): boolean {
  return 'toolCallId' in update && update.rawInput !== undefined && update.rawInput !== null;
}

function localFeedback(update: SessionUpdate): boolean {
  return update.sessionUpdate === 'agent_message_chunk' && /^local_[0-9a-f-]{36}$/.test(update.messageId ?? '');
}

// ACP cannot retract a streamed draft. Only the message immediately before a retry
// in this prompt is superseded. Earlier answers may contain exactly the same words.
function retriedChunks(updates: readonly SessionUpdate[], prompts: readonly { readonly at: number }[]): Set<SessionUpdate> {
  const starts = new Set(prompts.map(({ at }) => at));
  const retried = new Set<SessionUpdate>();
  const retry = /^Model request failed; retrying \(attempt \d+\)/;
  let message: Extract<SessionUpdate, { sessionUpdate: 'agent_message_chunk' }>[] = [];
  for (const [index, update] of updates.entries()) {
    // A pending tool preview can belong to the very attempt that is about to fail.
    if (starts.has(index) || update.sessionUpdate === 'user_message_chunk' || hasToolInput(update)) message = [];
    const notice = update.sessionUpdate === 'notice' ? update.title
      : update.sessionUpdate === 'agent_message_chunk' && !update.messageId && update.content.type === 'text' ? update.content.text.trimStart() : '';
    if (retry.test(notice)) {
      for (const chunk of message) retried.add(chunk);
      retried.add(update);
      message = [];
    } else if (update.sessionUpdate === 'agent_message_chunk') {
      if (message.at(-1)?.messageId !== update.messageId) message = [];
      message.push(update);
    }
  }
  return retried;
}

function shownMessagesOf(updates: readonly SessionUpdate[]): ShownMessage[] {
  return updates.flatMap((update): ShownMessage[] => {
    if ((update.sessionUpdate !== 'user_message_chunk' && update.sessionUpdate !== 'agent_message_chunk') || update.content.type !== 'text') return [];
    return [{ from: update.sessionUpdate === 'user_message_chunk' ? 'user' : 'model', text: update.content.text }];
  });
}

// The editor sends a file URI. The replay shows its decoded path with URL separators.
export function mentionedFile(uri: string, windows = process.platform === 'win32'): string {
  const path = fileURLToPath(uri, { windows });
  return windows ? path.replaceAll('\\', '/') : path;
}

export function userTextsOf(updates: readonly SessionUpdate[]): string[] {
  return updates.flatMap((update) => update.sessionUpdate === 'user_message_chunk' && update.content.type === 'text' ? [update.content.text] : []);
}

function approvalTexts(toolCall: ToolCallUpdate): string[] {
  const parts = toolCall.content ?? [];
  const texts = [toolCall.title ?? '', ...parts.flatMap((part) => (part.type === 'content' && part.content.type === 'text' ? part.content.text.split('\n') : []))];
  return texts.map((text) => text.trim()).filter((text) => text !== '');
}

function approvalPaths(toolCall: ToolCallUpdate): string[] {
  const diffs = (toolCall.content ?? []).flatMap((part) => (part.type === 'diff' ? [part.path] : []));
  const locations = (toolCall.locations ?? []).map((location) => location.path);
  const inputs = ['path', 'file_path'].flatMap((key) => {
    const value = property(toolCall.rawInput, key);
    return typeof value === 'string' ? [value] : [];
  });
  return [...diffs, ...locations, ...inputs];
}

function approvalShows(toolCall: ToolCallUpdate, { name, target }: ApprovalExpectation, workspace: string): boolean {
  if (toolCall.title !== name) return false;
  const texts = approvalTexts(toolCall);
  if (name !== 'Bash') return [...texts, ...approvalPaths(toolCall)].some((shown) => namesFile(shown, target, workspace));
  return property(toolCall.rawInput, 'command') === target || texts.some((text) => text === target || text.endsWith(`: ${target}`));
}

function approvalSubagent(toolCall: ToolCallUpdate): string | undefined {
  const line = approvalTexts(toolCall).find((text) => text.startsWith(APPROVAL_SUBAGENT));
  return line?.slice(APPROVAL_SUBAGENT.length);
}

function approvalChanges(toolCall: ToolCallUpdate): ChangedLines {
  const diffs = (toolCall.content ?? []).flatMap((part) => (part.type === 'diff' ? [part] : []));
  const linesOf = (text: string | null | undefined): string[] => (text ?? '').split('\n').map((line) => line.trim()).filter((line) => line !== '');
  const before = diffs.flatMap((diff) => linesOf(diff.oldText));
  const after = diffs.flatMap((diff) => linesOf(diff.newText));
  return { added: after.filter((line) => !before.includes(line)), removed: before.filter((line) => !after.includes(line)) };
}

function choicesOf(option: SessionConfigOption): SessionConfigSelectOption[] {
  if (option.type !== 'select') return [];
  return option.options.flatMap((entry) => ('group' in entry ? entry.options : [entry]));
}

function clipLine(line: string): string {
  return line.length > LONGEST_FRAME_LINE ? `${line.slice(0, LONGEST_FRAME_LINE)}…` : line;
}

function tailOf(bytes: Buffer, limit: number | undefined): { text: string; truncated: boolean } {
  if (limit === undefined || bytes.length <= limit) return { text: bytes.toString('utf8'), truncated: false };
  let start = bytes.length - limit;
  while (start < bytes.length && ((bytes[start] ?? 0) & UTF8_CONTINUATION_MASK) === UTF8_CONTINUATION_BITS) start += 1;
  return { text: bytes.subarray(start).toString('utf8'), truncated: true };
}

type TerminalAuthMethod = AuthMethodTerminal & { type: 'terminal' };

interface TerminalSignIn {
  readonly account: KimiAccount;
  readonly browser: StandInBrowser | undefined;
  readonly env: Readonly<Record<string, string>>;
}

function offersTerminalSignIn(method: AuthMethod): method is TerminalAuthMethod {
  return 'type' in method && method.type === 'terminal';
}

type EditorProcess = Pick<TestProcess, 'closed' | 'exit' | 'exited' | 'forceKill' | 'networkViolations' | 'onOutput' | 'pid' | 'stderrTail' | 'stdin'>;

export class AcpDriver implements SurfaceDriver<'acp'> {
  private readonly proc: EditorProcess;
  private readonly home: TestHome;
  private readonly mcpServers: McpServer[];
  private readonly bare: boolean;
  private readonly handled: ReadonlySet<string>;
  private readonly connection: ClientConnection;
  private readonly wire: string[] = [];
  private readonly timeline: WireEvent[] = [];
  private readonly garbage: string[] = [];
  private readonly unhandled: string[] = [];
  private readonly outside: string[] = [];
  private readonly updates: SessionUpdate[] = [];
  private readonly permissions: PendingPermission[] = [];
  private readonly spawned = new Map<string, Terminal>();
  private readonly signInTerminals: TestProcess[] = [];
  private readonly terminals = new Map<string, Terminal>();
  private readonly answered = new Set<JsonRpcId>();
  private readonly questionReplies = new Map<string, JsonRpcId>();
  private readonly questionsAnswered = new Map<string, number>();
  private readonly served = new Set<JsonRpcId>();
  private droppedWireLines = 0;
  private framedWireLines = 0;
  private receivedUpdates = 0;
  private decodedUpdates = 0;
  private sentPrompts = 0;
  private prompts: { readonly text: string; readonly at: number; readonly link?: string; readonly turn?: Turn }[] = [];
  private sessionId = '';
  private openedMode: string | undefined;
  private openedConfig: readonly SessionConfigOption[] = [];
  private modeBeforePlan: string | undefined;
  private restored = false;
  private reopens: { readonly list: boolean; readonly load: boolean; readonly resume: boolean; readonly fork: boolean; readonly delete: boolean } = { list: false, load: false, resume: false, fork: false, delete: false };
  private readonly leftSessions = new Set<string>();
  private pendingSession: SessionNotification[] | undefined;
  private sessionProblem: string | undefined;
  private turn: Turn | undefined;
  private readonly kimi: TerminalSignIn | undefined;
  private steers = false;
  private terminalAuth: TerminalAuthMethod | undefined;
  private signedOut = false;
  private readonly wireLog: { readonly recorder: WireRecorder; readonly file: string } | undefined;

  constructor(
    proc: EditorProcess,
    home: TestHome,
    bare: boolean,
    mcpServers: readonly EditorMcpServer[],
    kimi: TerminalSignIn | undefined,
    wireLog: { readonly recorder: WireRecorder; readonly file: string } | undefined,
  ) {
    this.proc = proc;
    this.wireLog = wireLog;
    this.kimi = kimi;
    this.home = home;
    this.bare = bare;
    this.mcpServers = mcpServers.map(({ name, url }) => ({ type: 'http', name, url, headers: [] }));
    this.handled = new Set(bare ? SESSION_METHODS : [...SESSION_METHODS, ...EDITOR_CAPABILITY_METHODS]);
    const session = client({ name: EDITOR_NAME })
      .onNotification(methods.client.session.update, ({ params }) => {
        this.decodedUpdates += 1;
        if (this.pendingSession) this.pendingSession.push(params);
        else this.acceptUpdate(params);
      })
      .onRequest(methods.client.session.requestPermission, ({ params, requestId }) => {
        if (!this.belongsToSession(params.sessionId, 'session/request_permission')) {
          return { outcome: { outcome: 'cancelled' } };
        }
        return new Promise<RequestPermissionResponse>((answer) => {
          this.permissions.push({ params, requestId, answer });
        });
      });
    this.connection = (bare ? session : this.withEditorCapabilities(this.withForms(session))).connect(this.stream());
  }

  private withForms(session: ReturnType<typeof client>): ReturnType<typeof client> {
    return session.onRequest(methods.client.elicitation.create, ({ params, requestId }) => {
      const form = questionForm(params);
      if (!this.belongsToSession(form.sessionId, methods.client.elicitation.create)) return { action: 'cancel' };
      return new Promise<CreateElicitationResponse>((submit) => {
        const [field] = form.fields;
        this.permissions.push({
          params: {
            sessionId: form.sessionId,
            toolCall: { toolCallId: form.toolCallId, title: QUESTION_TOOL },
            options: [...(field?.choices ?? []).map(({ title }, index) => ({ optionId: `q0_opt_${index}`, name: title, kind: 'allow_once' as const })), QUESTION_SKIP],
          },
          requestId,
          form: { message: form.message, fields: form.fields, submit },
          answer: () => submit({ action: 'cancel' }),
        });
      });
    });
  }

  private belongsToSession(sessionId: string, message: string): boolean {
    if (this.sessionId && sessionId === this.sessionId) return true;
    if (!this.leftSessions.has(sessionId)) {
      this.sessionProblem ??= `ACP ${message} came from unexpected session ${JSON.stringify(sessionId)} while the editor had ${JSON.stringify(this.sessionId)} open.`;
    }
    return false;
  }

  private acceptUpdate({ sessionId, update }: SessionNotification): void {
    if (!this.belongsToSession(sessionId, update.sessionUpdate)) return;
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      for (const part of update.content ?? []) {
        if (part.type === 'terminal' && !this.terminals.has(part.terminalId)) {
          this.sessionProblem ??= `ACP tool card ${update.toolCallId} refers to unavailable terminal ${part.terminalId}.`;
        }
      }
    }
    this.updates.push(update);
  }

  private selectSession(sessionId: string): void {
    if (this.sessionId) this.leftSessions.add(this.sessionId);
    this.leftSessions.delete(sessionId);
    this.sessionId = sessionId;
    this.updates.length = 0;
    this.timeline.length = 0;
    this.prompts = [];
    this.turn = undefined;
    this.modeBeforePlan = undefined;
  }

  private async withNewSession<T extends { sessionId: string } | undefined>(request: () => Promise<T>): Promise<T> {
    const pending: SessionNotification[] = [];
    this.pendingSession = pending;
    let session: T;
    try {
      session = await request();
    } finally {
      this.pendingSession = undefined;
    }
    if (session) this.selectSession(session.sessionId);
    for (const notification of pending) this.acceptUpdate(notification);
    if (this.sessionProblem) throw new Error(this.sessionProblem);
    return session;
  }

  private withEditorCapabilities(session: ReturnType<typeof client>): ReturnType<typeof client> {
    return session
      .onRequest(methods.client.fs.readTextFile, ({ params }) => this.readTextFile(params))
      .onRequest(methods.client.fs.writeTextFile, ({ params }) => this.writeTextFile(params))
      .onRequest(methods.client.terminal.create, ({ params }) => this.createTerminal(params))
      .onRequest(methods.client.terminal.output, ({ params }) => this.terminalOutput(params.terminalId))
      .onRequest(methods.client.terminal.waitForExit, ({ params }) => this.terminal(params.terminalId).exited)
      .onRequest(methods.client.terminal.kill, ({ params }) => {
        this.killCommand(this.terminal(params.terminalId));
        return {};
      })
      .onRequest(methods.client.terminal.release, ({ params }) => {
        this.killCommand(this.terminal(params.terminalId));
        this.terminals.delete(params.terminalId);
        return {};
      });
  }

  async open(resume: string | undefined, method: 'load' | 'resume' = 'load'): Promise<void> {
    const initialized = await this.response(
      'the agent to answer initialize',
      this.connection.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: this.bare ? { auth: { terminal: true } } : { fs: { readTextFile: true, writeTextFile: true }, elicitation: { form: {} }, terminal: true, session: { notices: {} }, auth: { terminal: true } },
      }),
    );
    if (initialized.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(`kimi acp answered initialize with protocol version ${String(initialized.protocolVersion)}; the editor speaks ${String(PROTOCOL_VERSION)}.`);
    }
    const offered = initialized.agentCapabilities;
    const sessions = offered?.sessionCapabilities;
    this.reopens = {
      list: (sessions?.list ?? undefined) !== undefined,
      load: offered?.loadSession === true,
      resume: (sessions?.resume ?? undefined) !== undefined,
      fork: (sessions?.fork ?? undefined) !== undefined,
      delete: (sessions?.delete ?? undefined) !== undefined,
    };
    this.steers = property(property(initialized['_meta'], 'steering'), 'supported') === true;
    this.terminalAuth = initialized.authMethods?.find(offersTerminalSignIn);
    if (resume === undefined) {
      const session = await this.createSession('the agent to create a session');
      if (session === undefined) {
        if (this.kimi === undefined) {
          throw new Error(`kimi acp answered session/new with authRequired, but the scenario gave the editor no account to sign in to.\n${this.describe()}`);
        }
        this.signedOut = true;
        return;
      }
      if (this.kimi?.account.only === true) {
        throw new Error(`kimi acp created session ${session.sessionId} for an editor that never signed in; a new install must answer session/new with authRequired until the user signs in.\n${this.describe()}`);
      }
      this.openedMode = session.modes?.currentModeId;
      this.openedConfig = session.configOptions ?? [];
      return;
    }
    if (method === 'resume') {
      await this.resume(resume);
      return;
    }
    if (initialized.agentCapabilities?.loadSession !== true) {
      throw new Error(`kimi acp does not offer session/load, so an editor cannot reopen session ${resume}.\n${this.describe()}`);
    }
    await this.load(resume);
  }

  private async resume(sessionId: string): Promise<void> {
    if (!this.reopens.resume) {
      throw new Error(`kimi acp does not offer session/resume, so an editor that keeps its conversation cannot reconnect to session ${sessionId}.\n${this.describe()}`);
    }
    this.selectSession(sessionId);
    const resumed = await this.response(
      `the agent to resume session ${sessionId}`,
      this.connection.agent.request(methods.agent.session.resume, { sessionId, cwd: this.home.workspace, mcpServers: this.mcpServers }),
    );
    const replayed = this.updates.filter((update) => HISTORY_UPDATES.has(update.sessionUpdate));
    if (replayed.length > 0) {
      throw new Error(
        `kimi acp sent ${replayed.length} history updates (${[...new Set(replayed.map((update) => update.sessionUpdate))].join(', ')}) before it answered session/resume; resuming must restore the session without replaying it, because the editor still shows the conversation.\n${this.describe()}`,
      );
    }
    this.openedMode = resumed.modes?.currentModeId;
    this.openedConfig = resumed.configOptions ?? [];
  }

  idle(): Promise<boolean> {
    return Promise.resolve(this.turnOver() && this.permissions.length === 0);
  }

  reopenState(): ReopenState {
    return { sessionId: this.sessionId };
  }

  async expectTranscript(text: string, expectedCount: 0 | 1 = 1): Promise<void> {
    const count = (): number => this.conversation().reduce((sum, entry) => sum + entry.split(text).length - 1, 0);
    if (expectedCount === 0) {
      await this.settledForSessions('expectTranscript()');
      const times = count();
      if (times > 0) throw new UnexpectedTranscriptText(text, times, this.conversation().join('\n'));
      return;
    }
    const state = await this.wait(`${JSON.stringify(text)} in the conversation`, () => {
      if (count() > 0) return 'shown' as const;
      return this.turnOver() ? ('over' as const) : undefined;
    });
    if (state === 'over') {
      throw new Error(`expectTranscript() did not find ${JSON.stringify(text)} in the conversation the editor holds:\n${this.conversation().join('\n')}`);
    }
    const times = count();
    if (times > 1) {
      throw new Error(`expectTranscript() found ${JSON.stringify(text)} ${times} times in the conversation; it must appear exactly once.\n${this.conversation().join('\n')}`);
    }
  }

  private conversation(): string[] {
    return [...userTextsOf(this.updates).map((text) => `user: ${text}`), ...this.prompts.map(({ text }) => `user: ${text}`), ...repliesOf(this.updates).map((text) => `assistant: ${text}`)];
  }

  async send(text: string): Promise<void> {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`send() needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
    await this.prompt(text, [{ type: 'text', text }]);
  }

  async mention(path: string, text: string): Promise<void> {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`mention() needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
    const file = join(this.home.workspace, path);
    if (!existsSync(file) || !statSync(file).isFile()) {
      throw new Error(`mention() found no file ${JSON.stringify(path)} in the workspace, so an editor would not offer it.\n${this.describe()}`);
    }
    await this.prompt(text, [
      { type: 'resource_link', uri: pathToFileURL(file).href, name: path.slice(path.lastIndexOf('/') + 1) },
      { type: 'text', text },
    ]);
  }

  async attach(path: string, text: string): Promise<void> {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`attach() needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
    const file = join(this.home.workspace, path);
    if (!existsSync(file) || !statSync(file).isFile()) {
      throw new Error(`attach() found no file ${JSON.stringify(path)} in the workspace to attach.\n${this.describe()}`);
    }
    const image = IMAGE_TYPES[extname(path).toLowerCase()];
    const attachment: ContentBlock =
      image === undefined
        ? { type: 'resource', resource: { uri: pathToFileURL(file).href, mimeType: 'text/plain', text: await readFile(file, 'utf8') } }
        : { type: 'image', mimeType: image, data: (await readFile(file)).toString('base64') };
    await this.prompt(text, [attachment, { type: 'text', text }]);
  }

  async steer(text: string): Promise<void> {
    if (this.turnOver()) throw new Error(`steer() needs a running turn, but the product is idle.\n${this.describe()}`);
    if (this.permissions.some(asksQuestion)) throw new Error(`steer() cannot reach the turn: ${QUESTION_PENDING}.\n${this.describe()}`);
    if (this.permissions.length > 0) {
      throw new Error(`steer() cannot send a message while an approval is pending; answer it with approve() or reject() first.\n${this.describe()}`);
    }
    if (!this.steers) throw new Error(`steer() needs ${STEERING_METHOD}, but kimi acp does not advertise it in initialize, so an editor offers no way to send a message while a turn runs.\n${this.describe()}`);
    const answer = await this.response(
      'the agent to take the message into the running turn',
      this.connection.agent.request(STEERING_METHOD, { sessionId: this.sessionId, prompt: [{ type: 'text', text }] }),
    );
    if (property(answer, 'outcome') !== 'injected') {
      throw new Error(`steer() sent ${JSON.stringify(text)}, but the agent did not take it into the running turn; it answered ${JSON.stringify(answer)}.\n${this.describe()}`);
    }
    this.prompts.push({ text, at: this.updates.length });
  }

  private async prompt(text: string, prompt: ContentBlock[]): Promise<void> {
    const turn: Turn = { prompt: text, updates: this.updates.length, timeline: this.timeline.length, stopReason: undefined, rejection: undefined, done: false };
    this.turn = turn;
    this.restored = false;
    const link = prompt.find((block) => block.type === 'resource_link');
    this.prompts.push({ text, turn, at: this.updates.length, ...(link === undefined ? {} : { link: mentionedFile(link.uri) }) });
    const sent = this.sentPrompts;
    void this.connection.agent.request(methods.agent.session.prompt, { sessionId: this.sessionId, prompt }).then(
      (response) => {
        turn.stopReason = response.stopReason;
        turn.done = true;
      },
      (error: unknown) => {
        turn.rejection = error;
        turn.done = true;
      },
    );
    await this.wait('session/prompt to be sent to the agent', () => (this.sentPrompts > sent ? true : undefined));
  }

  approve(options?: ApproveOptions): Promise<void> {
    return this.answerPermission('approve()', options?.for === 'session' ? APPROVE_ALWAYS : APPROVE_ONCE);
  }

  reject(): Promise<void> {
    return this.answerPermission('reject()', REJECT);
  }

  async expectApproval(expectation: ApprovalExpectation): Promise<void> {
    const wanted = describeApproval(expectation);
    const pending = await this.wait(`an approval for ${wanted}`, () => this.permissions[0] ?? (this.turnOver() ? null : undefined));
    if (pending === null) {
      this.assertPromptValid();
      throw new Error(`expectApproval() found no approval for ${wanted}: the turn ended without asking for one.\n${this.describe()}`);
    }
    if (asksQuestion(pending)) throw new Error(`expectApproval() found no approval for ${wanted}: ${QUESTION_PENDING}.\n${this.describe()}`);
    if (reviewsPlan(pending)) throw new Error(`expectApproval() found no approval for ${wanted}: ${PLAN_REVIEW_PENDING}.\n${this.describe()}`);
    const { toolCall } = pending.params;
    if (!approvalShows(toolCall, expectation, this.home.workspace)) {
      const shown = { title: toolCall.title, content: toolCall.content, rawInput: toolCall.rawInput, locations: toolCall.locations };
      throw new Error(`expectApproval() found an approval, but it does not show ${wanted}. The approval request shows:\n${JSON.stringify(shown, null, 2)}\n${this.describe()}`);
    }
    const from = approvalSubagent(toolCall);
    if (expectation.from !== undefined && from !== expectation.from) {
      throw new Error(`expectApproval() found the approval, but ${wrongSubagent(expectation.from, from)}. The approval request shows:\n${JSON.stringify(toolCall, null, 2)}\n${this.describe()}`);
    }
    const changes = approvalChanges(toolCall);
    const missing = missingChanges(expectation, changes);
    if (missing.length > 0) {
      throw new Error(`expectApproval() found the approval, but its change does not show ${missing.join(', ')}. The change shows:\n${describeChanges(changes)}\n${this.describe()}`);
    }
  }

  async approvePlan(approach?: string): Promise<void> {
    const pending = await this.pendingPlanReview('approvePlan()');
    const approaches = planApproaches(pending);
    const offered = approaches.map((option) => JSON.stringify(option.name)).join(', ');
    if (approach === undefined) {
      if (approaches.length > 0) throw new Error(`approvePlan() found no approach "${PLAN_APPROVE.name}" to approve: the plan review offers the approaches ${offered}; name the one to approve.\n${this.describe()}`);
      await this.answerPlanReview(pending, PLAN_APPROVE.optionId);
      return;
    }
    const choice = approaches.find((option) => option.name === approach);
    if (choice === undefined) {
      const reason = approaches.length === 0 ? `the plan review offers no approaches, only ${JSON.stringify(PLAN_APPROVE.name)}` : `the plan review offers ${offered}`;
      throw new Error(`approvePlan() found no approach ${JSON.stringify(approach)} to approve: ${reason}.\n${this.describe()}`);
    }
    await this.answerPlanReview(pending, choice.optionId);
  }

  async rejectPlanAndExit(): Promise<void> {
    await this.answerPlanReview(await this.pendingPlanReview('rejectPlanAndExit()'), PLAN_REJECT_AND_EXIT);
  }

  async expectPlanReview(text: string, control?: Control<readonly string[]>): Promise<void> {
    const pending = await this.pendingPlanReview('expectPlanReview()');
    const shown = toolCallText(pending);
    if (!squashed(shown).includes(squashed(text))) {
      const verified = control?.against.every(line => squashed(shown).includes(squashed(line))) === true;
      throw mismatch(`expectPlanReview() found the plan review, but its request does not show ${JSON.stringify(text)}. The request shows:\n${shown}\n${this.describe()}`, verified);
    }
  }

  async answer(option: string): Promise<void> {
    const pending = await this.pendingQuestion('answer()');
    const asked = this.askedQuestions(pending);
    if (asked.length > 1) {
      throw new Error(`answer() answers one question at a time, but the model asked ${asked.length} at once; dismiss them with dismissQuestion().\n${this.describe()}`);
    }
    const offered = pending.params.options.filter((candidate) => candidate.optionId !== QUESTION_SKIP.optionId);
    const choice = offered.find((candidate) => candidate.name === option);
    if (choice === undefined) {
      throw new Error(`answer() found no option ${JSON.stringify(option)}. The question offers: ${offered.map((candidate) => JSON.stringify(candidate.name)).join(', ')}.\n${this.describe()}`);
    }
    if (pending.form?.fields[0]?.several === true) {
      throw new Error(`answer() picks one option, but the form lets the user pick several options; use answerSeveral().\n${this.describe()}`);
    }
    await this.answerQuestion(pending, choice.optionId, [[option]]);
  }

  async answerSeveral(options: readonly string[]): Promise<void> {
    const pending = await this.pendingQuestion('answerSeveral()');
    const field = pending.form?.fields[0];
    if (field === undefined) throw new Error(`answerSeveral() needs an editor that shows forms; a permission request takes a single option.\n${this.describe()}`);
    if (this.askedQuestions(pending).length > 1) throw new Error(`answerSeveral() answers one question at a time, but the model asked several at once.\n${this.describe()}`);
    if (!field.several) throw new Error(`answerSeveral() needs a question that lets the user pick several options, but this one takes one.\n${this.describe()}`);
    for (const option of options) {
      if (!field.choices.some(({ title }) => title === option)) {
        throw new Error(`answerSeveral() found no option ${JSON.stringify(option)}. The question offers: ${field.choices.map(({ title }) => JSON.stringify(title)).join(', ')}.\n${this.describe()}`);
      }
    }
    await this.answerQuestion(pending, '', [options]);
  }

  async answerEach(options: readonly string[]): Promise<void> {
    const pending = await this.pendingQuestion('answerEach()');
    const asked = this.askedQuestions(pending);
    const fields = pending.form?.fields;
    if (asked.length !== options.length || (fields ?? asked).length !== options.length) {
      throw new Error(`answerEach() got ${options.length} answers, but the model asked ${asked.length} questions and the form has ${fields?.length ?? 'no'} fields; give one answer for each question.\n${this.describe()}`);
    }
    if (fields === undefined) {
      await this.answerOneByOne(pending, asked, options);
      return;
    }
    for (const [index, option] of options.entries()) {
      const { several, choices } = fields[index]!;
      if (several || !choices.some(({ title }) => title === option)) {
        throw new Error(`answerEach() found no single choice ${JSON.stringify(option)} at question ${index + 1}. It offers: ${choices.map(({ title }) => JSON.stringify(title)).join(', ')}.\n${this.describe()}`);
      }
    }
    await this.answerQuestion(pending, '', options.map((option) => [option]));
  }

  async answerOther(text: string): Promise<void> {
    const pending = await this.pendingQuestion('answerOther()');
    const field = pending.form?.fields[0];
    if (field === undefined) throw new Error(`answerOther() needs an editor that shows forms; a permission request takes only the listed options.\n${this.describe()}`);
    if (this.askedQuestions(pending).length > 1) throw new Error(`answerOther() answers one question at a time, but the model asked several at once.\n${this.describe()}`);
    await this.answerQuestion(pending, '', { [field.textKey]: text });
  }

  async dismissQuestion(): Promise<void> {
    const pending = await this.pendingQuestion('dismissQuestion()');
    const left = pending.form === undefined ? this.askedQuestions(pending).length - (this.questionsAnswered.get(pending.params.toolCall.toolCallId) ?? 0) : 1;
    await this.answerQuestion(pending, QUESTION_SKIP.optionId, undefined);
    for (let i = 1; i < left; i += 1) await this.answerQuestion(await this.pendingQuestion('dismissQuestion()'), QUESTION_SKIP.optionId, undefined);
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const name = PERMISSION_MODE_NAMES[mode];
    const modeId = SESSION_MODES[mode];
    this.assertModeSwitchable('setPermissionMode()');
    if (this.sessionMode() === modeId) {
      throw new Error(`setPermissionMode() asked for ${name}, but that is already the permission mode: the session is in mode ${modeId}.\n${this.describe()}`);
    }
    await this.switchMode('setPermissionMode()', modeId);
  }

  async setPlanMode(state: PlanModeState): Promise<void> {
    this.assertModeSwitchable('setPlanMode()');
    const current = this.sessionMode();
    if ((current === PLAN_MODE) === (state === 'on')) {
      throw new Error(`setPlanMode() asked to turn plan mode ${state}, but plan mode is already ${state}: the session is in mode ${String(current)}.\n${this.describe()}`);
    }
    await this.switchMode('setPlanMode()', state === 'on' ? PLAN_MODE : (this.modeBeforePlan ?? SESSION_MODES.manual));
    this.modeBeforePlan = state === 'on' ? current : undefined;
  }

  private assertModeSwitchable(verb: string): void {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`${verb} needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
  }

  private async switchMode(verb: string, modeId: string): Promise<void> {
    const mark = this.updates.length;
    await this.response(`the agent to switch the session to mode ${modeId}`, this.connection.agent.request(methods.agent.session.setMode, { sessionId: this.sessionId, modeId }));
    await this.wait('the agent to send every session/update it announced', () => (this.decodedUpdates >= this.receivedUpdates ? true : undefined));
    const reported = this.updates.slice(mark).some((update) => update.sessionUpdate === 'current_mode_update' && update.currentModeId === modeId);
    if (!reported) {
      throw new Error(`${verb} switched the session to mode ${modeId}, but the agent never reported it with current_mode_update.\n${this.describe()}`);
    }
  }

  async switchModel(name: string, options?: SwitchOptions): Promise<void> {
    if (options !== undefined) throw new Error(`switchModel() cannot answer a question: ${NEVER_ASKS_BEFORE_A_SWITCH}`);
    this.assertIdle('switchModel()');
    await this.pickModel('switchModel()', name);
  }

  async switchModelDuringTurn(name: string): Promise<void> {
    const verb = 'switchModelDuringTurn()';
    if (this.permissions.length > 0) throw new Error(`${verb} cannot tell a turn at work from one waiting for an answer; answer the pending request first.\n${this.describe()}`);
    if (this.turnOver()) throw new Error(`${verb} needs a running turn, but the product is idle.\n${this.describe()}`);
    await this.pickModel(verb, name);
    if (this.turnOver()) throw new Error(`${verb} needs a running turn, but it ended before the model changed.\n${this.describe()}`);
  }

  private async pickModel(verb: string, name: string): Promise<void> {
    const option = await this.configOption(verb, MODEL_OPTION);
    const offered = choicesOf(option);
    const choice = offered.find((candidate) => candidate.name === name);
    if (choice === undefined) {
      throw new Error(`${verb} asked for ${JSON.stringify(name)}, but the agent offers only ${offered.map((candidate) => JSON.stringify(candidate.name)).join(', ')}.\n${this.describe()}`);
    }
    if (option.currentValue === choice.value) {
      throw new Error(`${verb} asked for ${JSON.stringify(name)}, but that is already the model: the session uses ${choice.value}.\n${this.describe()}`);
    }
    await this.setConfigOption(verb, option, choice.value);
  }

  async setThinkingEffort(effort: string, options?: SwitchOptions<'continue' | 'cancel'>): Promise<void> {
    if (options !== undefined) throw new Error(`setThinkingEffort() cannot answer a question: ${NEVER_ASKS_BEFORE_A_SWITCH}`);
    this.assertIdle('setThinkingEffort()');
    const option = await this.configOption('setThinkingEffort()', THINKING_OPTION);
    const offered = choicesOf(option);
    if (!offered.some((candidate) => candidate.value === effort)) {
      throw new Error(`setThinkingEffort() asked for ${JSON.stringify(effort)}, but the agent offers only ${offered.map((candidate) => JSON.stringify(candidate.value)).join(', ')}.\n${this.describe()}`);
    }
    if (option.currentValue === effort) {
      throw new Error(`setThinkingEffort() asked for ${JSON.stringify(effort)}, but that is already the thinking effort.\n${this.describe()}`);
    }
    await this.setConfigOption('setThinkingEffort()', option, effort);
  }

  async compact(instruction?: string): Promise<void> {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`compact() needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
    await this.send(instruction === undefined ? COMPACT_COMMAND : `${COMPACT_COMMAND} ${instruction}`);
    const turn = this.turn;
    if (turn === undefined) throw new Error(`compact() lost the /compact prompt.\n${this.describe()}`);
    const outcome = await this.wait('the agent to report that the compaction finished', () => {
      if (!this.turnOver()) return undefined;
      const said = repliesOf(this.updates.slice(turn.updates)).join('\n');
      if (said.includes(COMPACTION_DONE)) return 'done' as const;
      return COMPACTION_FAILURES.some((failure) => said.includes(failure)) ? ('failed' as const) : undefined;
    });
    this.assertPromptValid();
    if (outcome === 'failed') throw new Error(`compact() saw the compaction cancelled or failed.\n${this.describe()}`);
  }

  async fork(): Promise<void> {
    await this.settledForSessions('fork()');
    if (!this.reopens.fork || !this.reopens.load) throw new Error(`fork() needs session/fork and session/load, but kimi acp does not offer both.\n${this.describe()}`);
    if (this.conversation().length === 0) throw new Error(`fork() needs a session with messages, but the editor holds none.\n${this.describe()}`);
    const original = this.sessionId;
    const forked = await this.withNewSession(() => this.response(
      `the agent to fork session ${this.sessionId}`,
      this.connection.agent.request(methods.agent.session.fork, { sessionId: this.sessionId, cwd: this.home.workspace, mcpServers: this.mcpServers }),
    ));
    if (forked.sessionId === original) throw new Error(`fork() asked for a fork, but the agent answered with the current session, ${forked.sessionId}.\n${this.describe()}`);
    await this.load(forked.sessionId);
  }

  async deleteSession(title: string): Promise<void> {
    await this.settledForSessions('deleteSession()');
    if (!this.reopens.delete) throw new Error(`deleteSession() needs session/delete, but kimi acp does not advertise it.\n${this.describe()}`);
    const sessions = await this.listedSessions('deleteSession()');
    const matching = sessions.filter((session) => session.title === title);
    if (matching.length !== 1 || matching[0]!.sessionId === this.sessionId) {
      const reason =
        matching.length === 0 ? 'no session has that title' : matching.length > 1 ? `${matching.length} sessions have that title` : 'it is the open session; open another one first';
      throw new Error(`deleteSession() cannot pick the session ${JSON.stringify(title)}: ${reason}. session/list returns ${this.describeSessions(sessions)}.\n${this.describe()}`);
    }
    const target = matching[0]!.sessionId;
    await this.response(`the agent to delete session ${target}`, this.connection.agent.request(methods.agent.session.delete, { sessionId: target }));
    const after = await this.listedSessions('deleteSession()');
    if (after.some((session) => session.sessionId === target)) {
      throw new Error(`deleteSession() deleted ${JSON.stringify(title)}, but session/list still returns it: ${this.describeSessions(after)}.\n${this.describe()}`);
    }
  }

  async expectSessions(titles: readonly string[], control?: Control<readonly string[]>): Promise<void> {
    await this.settledForSessions('expectSessions()');
    const sessions = await this.listedSessions('expectSessions()');
    const mismatch = sessionMismatch(titles, sessions.map((session) => session.title ?? ''));
    if (mismatch !== undefined) {
      const { wanted, listed } = mismatch;
      const message = `expectSessions() wanted session/list to return ${JSON.stringify(wanted)}, but it returns ${JSON.stringify(listed)}.\n${this.describe()}`;
      if (control && !sessionMismatch(control.against, listed)) throw new ObservedMismatch(message);
      throw new Error(message);
    }
  }

  private async settledForSessions(verb: string): Promise<void> {
    const state = await this.wait('the turn to end', () => {
      if (this.permissions.length > 0) return 'waiting' as const;
      return this.turnOver() && this.decodedUpdates >= this.receivedUpdates ? ('idle' as const) : undefined;
    });
    if (state === 'waiting') throw new Error(`${verb} needs an idle product, but an approval or a question is pending.\n${this.describe()}`);
  }

  private async listedSessions(verb: string): Promise<SessionInfo[]> {
    if (!this.reopens.list) throw new Error(`${verb} needs session/list, but kimi acp does not advertise it.\n${this.describe()}`);
    const sessions: SessionInfo[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.response('the agent to list the sessions', this.connection.agent.request(methods.agent.session.list, { cwd: this.home.workspace, cursor }));
      sessions.push(...page.sessions);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return sessions;
  }

  private describeSessions(sessions: readonly SessionInfo[]): string {
    if (sessions.length === 0) return 'no sessions';
    return sessions.map((session) => `${JSON.stringify(session.title ?? null)}${session.sessionId === this.sessionId ? ' (open)' : ''}`).join(', ');
  }

  /** The agent does not send the user's own prompts back while the editor has them, only when it reopens the session. */
  async shownConversation(_said?: Said, main: readonly TaskEvidence[] = [], stoppedBeforeRequest: readonly boolean[] = []): Promise<ShownConversation> {
    await this.wait('the agent to send every session/update it announced', () => (this.decodedUpdates >= this.receivedUpdates ? true : undefined));
    const entries: { readonly from: ShownEntry['from']; text: string }[] = [];
    const add = (from: 'user' | 'model', text: string): void => {
      const last = entries.at(-1);
      if (last?.from === from) last.text += text;
      else if (text.trim() !== '') entries.push({ from, text });
    };
    const addPrompt = ({ text, link = '' }: (typeof this.prompts)[number]): void => add('user', `${link}${text}`);
    // The product keeps no record of a call that the user stopped before the model had finished writing it.
    const written = new Set(this.updates.flatMap((update) => ('toolCallId' in update && hasToolInput(update) ? [update.toolCallId] : [])));
    const tools = new Map(toolsOf(this.updates).filter(({ id }) => written.has(id)).map((tool) => [tool.id, tool]));
    const cancelled = this.prompts.filter(({ turn }) => turn?.stopReason === 'cancelled');
    const unsubmitted = cancelled.length === stoppedBeforeRequest.length ? cancelled.filter((_, index) => stoppedBeforeRequest[index]) : [];
    const prompts = this.prompts.filter((prompt, index) => {
      if (unsubmitted.includes(prompt)) return false;
      const { text, at } = prompt;
      if (!text.startsWith('/')) return true;
      // Skill and plugin invocations enter the conversation. Local commands only return feedback.
      const updates = this.updates.slice(at, this.prompts[index + 1]?.at);
      return !updates.some(localFeedback) || updates.some((update) =>
        update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'agent_thought_chunk' ||
        (update.sessionUpdate === 'agent_message_chunk' && !localFeedback(update)));
    });
    const background = new Set(this.updates.flatMap((update) => ('toolCallId' in update && cardStage(update) === 'background' ? [update.toolCallId] : [])));
    for (const tool of tools.values()) if (tool.name === 'Agent' && tool.backgroundPrompt !== undefined) background.add(tool.id);
    const taskOf = background.size > 0 ? backgroundTasks(main) : undefined;
    const liveFrom = this.prompts[0]?.at ?? Infinity;
    const retried = retriedChunks(this.updates, prompts);
    for (const [index, update] of this.updates.entries()) {
      while (prompts[0] !== undefined && prompts[0].at <= index) addPrompt(prompts.shift()!);
      if (retried.has(update)) continue;
      if (localFeedback(update)) continue;
      for (const { from, text } of shownMessagesOf([update])) add(from, text);
      if (update.sessionUpdate !== 'tool_call') continue;
      const tool = tools.get(update.toolCallId);
      if (tool === undefined || !tools.delete(tool.id)) continue;
      const task = background.has(tool.id) ? taskOf?.(tool, index >= liveFrom) : undefined;
      if (task) entries.push({ from: 'task', text: task });
      else {
        const name = tool.name === 'Agent' ? [tool.name, originalCallId(tool), agentId(tool.shownText), startedTask(tool.shownText)].filter(Boolean).join(' ') : tool.name;
        entries.push({ from: 'tools', text: `${name} ${tool.status ?? 'running'}` });
      }
    }
    for (const prompt of prompts) addPrompt(prompt);
    return { entries, whole: true };
  }

  private async load(sessionId: string): Promise<void> {
    this.selectSession(sessionId);
    const loaded = await this.response(
      `the agent to load session ${sessionId}`,
      this.connection.agent.request(methods.agent.session.load, { sessionId, cwd: this.home.workspace, mcpServers: this.mcpServers }),
    );
    this.restored = true;
    this.openedMode = loaded.modes?.currentModeId;
    this.openedConfig = loaded.configOptions ?? [];
  }

  async useSkill(name: string, args?: string): Promise<void> {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`useSkill() needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
    const command = `${SKILL_COMMAND}${name}`;
    const offered = await this.wait('the agent to publish its commands with available_commands_update', () => this.availableCommands());
    if (!offered.includes(command)) {
      throw new Error(`useSkill() found no /${command} among the commands the agent offers the editor: ${offered.map((offer) => `/${offer}`).join(', ')}.\n${this.describe()}`);
    }
    await this.send(args === undefined ? `/${command}` : `/${command} ${args}`);
  }

  async newSession(): Promise<void> {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`newSession() needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
    await this.wait('the agent to send every session/update it announced', () => (this.decodedUpdates >= this.receivedUpdates ? true : undefined));
    const original = this.sessionId;
    const session = await this.createSession('the agent to create a new session');
    if (!session) throw new Error(`newSession() received authRequired from the agent.\n${this.describe()}`);
    if (session.sessionId === original) {
      throw new Error(`newSession() asked for a new session, but the agent answered with the current one, ${session.sessionId}.\n${this.describe()}`);
    }
    this.openedMode = session.modes?.currentModeId;
    this.openedConfig = session.configOptions ?? [];
    this.restored = false;
  }

  async signIn(ending: SignInEnding = 'signed-in'): Promise<void> {
    if (this.kimi === undefined) throw new Error('signIn() needs the fake Kimi account; give the scenario the kimiAccount option.');
    if (ending === 'cancelled') {
      throw new Error(`signIn('cancelled') is not supported over ACP: the editor's sign-in runs ${TERMINAL_SIGN_IN} in a terminal of its own, and no scenario cancels it there. Leave ACP out with except.`);
    }
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`signIn() needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
    if (!this.signedOut) {
      throw new Error(`signIn() found the editor signed in already: kimi acp has not answered it with authRequired, so an editor offers no sign-in.\n${this.describe()}`);
    }
    const method = this.terminalAuth;
    if (method === undefined) throw new Error(`signIn() found no terminal sign-in among the auth methods kimi acp offered in initialize.\n${this.describe()}`);
    await this.signInInTerminal(this.kimi, method, ending);
    if (ending !== 'signed-in') return;
    if (this.sessionId !== '') {
      this.signedOut = false;
      return;
    }
    const session = await this.createSession('the agent to create a session after the sign-in');
    if (session === undefined) throw new Error(`signIn() finished ${TERMINAL_SIGN_IN}, but kimi acp still answers session/new with authRequired.\n${this.describe()}`);
    this.signedOut = false;
    this.openedMode = session.modes?.currentModeId;
    this.openedConfig = session.configOptions ?? [];
  }

  private async signInInTerminal({ account, browser, env }: TerminalSignIn, method: TerminalAuthMethod, ending: SignInEnding): Promise<void> {
    const issued = account.signIns().length;
    const terminal = TestProcess.start({
      label: TERMINAL_SIGN_IN,
      command: kimiCliCommand(),
      args: ['acp', ...(method.args ?? [])],
      cwd: this.home.workspace,
      env: { ...env, ...method.env },
      logDir: this.home.root,
      fetchStubs: offlineStubs(),
    });
    this.signInTerminals.push(terminal);
    try {
      const login = await this.wait(`${TERMINAL_SIGN_IN} to show a verification code`, () => {
        const started = account.signIns()[issued];
        if (started !== undefined && terminal.stderrTail().includes(started.userCode)) return started;
        return terminal.exit() === undefined ? undefined : null;
      });
      if (login === null) throw new Error(`signIn() ran ${TERMINAL_SIGN_IN}, but it exited before it showed a verification code.\n${terminal.describe()}`);
      if (browser !== undefined) {
        const { problem } = await this.wait(`${TERMINAL_SIGN_IN} to open ${login.verificationUrl} in the browser`, () => browser.outcomeOf(login.verificationUrl));
        if (problem !== undefined) throw new Error(`signIn() ran ${TERMINAL_SIGN_IN}, but the stand-in browser did not open ${login.verificationUrl}. ${problem}`);
      }
      await loadSignInPage(login.verificationUrl);
      const exit = await this.wait(`${TERMINAL_SIGN_IN} to finish`, () => terminal.exit());
      if (ending !== 'signed-in') {
        const failed = exit.code === null ? exit.signal !== null : exit.code !== 0;
        const state = account.signIns()[issued]?.state;
        if (!failed || !terminal.stderrTail().includes('Login cancelled') || state !== 'denied') {
          throw new Error(`signIn() expected the sign-in to be ${ending}, but ${TERMINAL_SIGN_IN} exited with code ${String(exit.code)} and signal ${String(exit.signal)}, the account recorded ${String(state)}, and stderr was:\n${terminal.stderrTail()}`);
        }
        return;
      }
      if (exit.code !== 0) {
        throw new Error(`signIn() saw ${TERMINAL_SIGN_IN} report that the sign-in did not finish (exit code ${String(exit.code)}):\n${terminal.stderrTail()}`);
      }
    } finally {
      if (terminal.exit() === undefined) await terminal.forceKill();
    }
  }

  async signOut(): Promise<void> {
    if (this.kimi === undefined) throw new Error('signOut() needs the fake Kimi account; give the scenario the kimiAccount option.');
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`signOut() needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
    if (this.signedOut) {
      throw new Error(`signOut() found nobody signed in: kimi acp last answered the editor with authRequired, so there is nobody to sign out.\n${this.describe()}`);
    }
    await this.response('the agent to sign out', this.connection.agent.request(methods.agent.logout, {}));
    const session = await this.createSession('the agent to answer session/new after the sign-out');
    if (session !== undefined) {
      throw new Error(`signOut() asked kimi acp to sign out, but it still created session ${session.sessionId} without asking the editor to sign in.\n${this.describe()}`);
    }
    this.signedOut = true;
  }

  private async createSession(label: string): Promise<NewSessionResponse | undefined> {
    return this.withNewSession(() => this.response(
      label,
      this.connection.agent.request(methods.agent.session.new, { cwd: this.home.workspace, mcpServers: this.mcpServers }).catch(
        (error: unknown) => {
          if (property(error, 'code') === AUTH_REQUIRED) return undefined;
          throw error;
        },
      ),
    ));
  }

  async openSession(title: string, turns?: readonly ShownTurn[]): Promise<void> {
    const target = await this.otherListedSession('openSession()', title);
    await this.load(target.sessionId);
    await this.wait('the agent to send every session/update it announced', () => (this.decodedUpdates >= this.receivedUpdates ? true : undefined));
    if (!userTextsOf(this.updates).some((text) => text.trim() === firstPromptOf(title))) {
      throw new Error(`openSession() loaded session ${target.sessionId}, but its replay shows no user message ${JSON.stringify(title)}:\n${this.conversation().join('\n')}\n${this.describe()}`);
    }
    const problem = turns === undefined ? undefined : turnsProblem(shownMessagesOf(this.updates), turns);
    if (problem !== undefined) throw new Error(`openSession() loaded session ${target.sessionId} and read its replay: ${problem}.\n${this.describe()}`);
  }

  async openBrokenSession(title: string, problem: string): Promise<void> {
    const target = await this.otherListedSession('openBrokenSession()', title);
    const loading = this.connection.agent.request(methods.agent.session.load, { sessionId: target.sessionId, cwd: this.home.workspace, mcpServers: this.mcpServers });
    const failure = await this.failureOf(`the agent to answer session/load for ${target.sessionId}`, loading);
    if (failure === undefined) {
      throw new Error(`openBrokenSession() asked kimi acp to load ${target.sessionId}, which this release cannot read, but it loaded the session instead of failing with ${JSON.stringify(problem)}.\n${this.describe()}`);
    }
    if (!failure.includes(problem)) {
      throw new Error(`openBrokenSession() saw kimi acp refuse to load ${target.sessionId}, but its error does not tell the editor ${JSON.stringify(problem)}; it says: ${failure}\n${this.describe()}`);
    }
  }

  private async otherListedSession(verb: string, title: string): Promise<{ readonly sessionId: string }> {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`${verb} needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
    if (!this.reopens.list || !this.reopens.load) {
      throw new Error(`kimi acp does not offer both session/list and session/load, so an editor cannot show its earlier sessions and reopen one.\n${this.describe()}`);
    }
    await this.wait('the agent to send every session/update it announced', () => (this.decodedUpdates >= this.receivedUpdates ? true : undefined));
    const listed = await this.response('the agent to list its sessions', this.connection.agent.request(methods.agent.session.list, {}));
    const titled = listed.sessions.filter((session) => session.title === title);
    const target = titled[0];
    if (target === undefined || titled.length > 1) {
      const shown = listed.sessions.map((session) => `- ${JSON.stringify(session.title ?? null)} (${session.sessionId})`).join('\n');
      const problem = target === undefined ? `found no session titled ${JSON.stringify(title)}` : `found ${titled.length} sessions titled ${JSON.stringify(title)}`;
      throw new Error(`${verb} ${problem} in session/list. The agent lists:\n${shown === '' ? '(no sessions)' : shown}\n${this.describe()}`);
    }
    if (target.sessionId === this.sessionId) {
      throw new Error(`${verb} found that the session titled ${JSON.stringify(title)} is the session already open (${this.sessionId}); go back to another session.\n${this.describe()}`);
    }
    return target;
  }

  async stop(evidence?: DriverEvidence): Promise<void> {
    const turn = this.turn;
    if (turn === undefined || turn.done) throw new Error(`stop() needs a running turn, but the product is idle.\n${this.describe()}`);
    if (this.permissions.some(asksQuestion)) {
      throw new Error(
        `stop() cannot stop the turn: ${QUESTION_PENDING}. The terminal UI, Desktop and Web cannot stop a turn without answering its question, so the editor does not either.\n${this.describe()}`,
      );
    }
    await this.connection.agent.notify(methods.agent.session.cancel, { sessionId: this.sessionId });
    if (evidence) evidence.input = 'cancel-notification';
    const unanswered: PendingPermission[] = [];
    const cancelPending = (): void => {
      for (const pending of this.permissions.splice(0)) {
        pending.answer({ outcome: { outcome: 'cancelled' } });
        unanswered.push(pending);
      }
    };
    cancelPending();
    await this.wait('the turn to stop', () => {
      cancelPending();
      return this.turnOver() ? true : undefined;
    });
    await this.wait('the editor to answer the approval requests of the stopped turn', () =>
      unanswered.every((pending) => this.answered.has(pending.requestId)) ? true : undefined,
    );
    this.assertPromptValid();
    if (turn.stopReason !== 'cancelled') {
      throw new Error(`stop() did not interrupt the turn: it ended with stop reason ${String(turn.stopReason)}.\n${this.describe()}`);
    }
    if (evidence) evidence.observed = 'stopped';
  }

  async waitIdle(): Promise<void> {
    const state = await this.wait('the turn to end', () => {
      const pending = this.permissions[0];
      if (pending !== undefined) return asksQuestion(pending) ? ('question' as const) : reviewsPlan(pending) ? ('plan' as const) : ('approval' as const);
      return this.turnOver() ? ('idle' as const) : undefined;
    });
    if (state === 'question') throw new Error(`waitIdle() found the turn waiting: ${QUESTION_PENDING}.\n${this.describe()}`);
    if (state === 'plan') throw new Error(`waitIdle() found the turn waiting: ${PLAN_REVIEW_PENDING}.\n${this.describe()}`);
    if (state === 'approval') {
      throw new Error(`waitIdle() found a pending approval; answer it with approve() or reject() first.\n${this.describe()}`);
    }
    this.assertPromptValid();
    const turn = this.turn;
    if (turn?.stopReason === 'end_turn' && !turn.prompt.trimStart().startsWith('/')) {
      if (turn.responseAt === undefined) throw new Error('Missing the session/prompt response in the ACP message log.');
      const open = openCards(this.timeline.slice(turn.timeline, turn.responseAt), 'arguments');
      if (open.length > 0) throw new Error(`session/prompt ended with unfinished tool arguments on card(s) ${open.join(', ')}.\n${this.describe()}`);
    }
  }

  async listEditorTasks(expected: readonly EditorTask[]): Promise<void> {
    const offered = await this.wait('the editor to receive its slash commands', () => this.availableCommands());
    if (!offered.includes('tasks')) throw new Error('listEditorTasks() found no /tasks command in the editor.');
    await this.send('/tasks');
    await this.waitIdle();
    if (this.turn?.stopReason !== 'end_turn') throw new Error(`/tasks did not finish normally.\n${this.describe()}`);
    const replies = repliesOf(this.turnUpdates());
    const [header, ...rows] = replies[0]?.trim().split(/\r?\n/) ?? [];
    const title = expected.length === 0 ? 'No background tasks.' : `Background tasks (${expected.length}):`;
    const wanted = expected.map(({ id, description }) => `- ${id}: ${description} (running)`).toSorted();
    if (replies.length !== 1 || header !== title || JSON.stringify(rows.toSorted()) !== JSON.stringify(wanted)) {
      throw new Error(`listEditorTasks() expected ${JSON.stringify([title, ...wanted])} but /tasks returned ${JSON.stringify(replies)}.`);
    }
    if (expected.length !== 0) return;
    const from = this.turn.timeline;
    const running = openCards(this.timeline.slice(0, from), 'background');
    if (running.length > 0) {
      await this.wait(`the editor to finish background command card(s) ${running.join(', ')} after /tasks reported none`, () => {
        const updates = this.timeline.slice(from);
        return running.every(id => updates.some(event => event.tool === id && event.settled)) ? true : undefined;
      });
    }
  }

  async expectRetrying(attempt: number, options: RetryingOptions = {}): Promise<void> {
    const wanted = `retrying (attempt ${attempt})`;
    const seen = (): string[] => this.updates.slice(this.turn?.updates ?? 0).flatMap((update) => [...JSON.stringify(update).matchAll(/retrying \(attempt \d+\)/g)].map((match) => match[0]));
    const outcome = await this.wait(`the editor to hear that the model is retried as attempt ${attempt}`, () => {
      if (options.still === true && this.turn?.done === true) return 'ended' as const;
      if (seen().includes(wanted)) return 'shown' as const;
      return this.turn?.done === true ? ('over' as const) : undefined;
    });
    if (outcome === 'ended') throw new Error(`expectRetrying() wanted the editor to be told about attempt ${attempt} while the turn runs, but the turn ended without it.\n${this.describe()}`);
    if (outcome === 'over') throw new Error(`expectRetrying() wanted the editor to hear about attempt ${attempt}, but the turn ended after ${seen().length === 0 ? 'no retry notice' : JSON.stringify(seen())}.\n${this.describe()}`);
  }

  async expectContextUsage(tokens: number, window: number = DEFAULT_WINDOW): Promise<void> {
    let latest: { readonly used?: unknown; readonly size?: unknown } | undefined;
    try {
      await this.wait(`the editor to receive a usage update of ${tokens} tokens`, () => {
        latest = this.updates.findLast((update) => update.sessionUpdate === 'usage_update') as typeof latest;
        return latest?.used === tokens && latest.size === window ? true : undefined;
      });
    } catch (cause) {
      const shown = latest === undefined ? 'received no usage update' : `last received used ${String(latest.used)} of ${String(latest.size)}`;
      throw new Error(`expectContextUsage() wanted the editor to receive the ${tokens} tokens the model reported of a ${window}-token window, but it ${shown}.\n${this.describe()}`, { cause });
    }
  }

  async waitForUsageUpdates(count: number): Promise<void> {
    const received = await this.wait(`the editor to receive ${count} usage updates for the session`, () => {
      const updates = this.updates.filter((update) => update.sessionUpdate === 'usage_update').length;
      return updates >= count ? updates : undefined;
    });
    if (received !== count) {
      throw new Error(`waitForUsageUpdates() expected ${count}, received ${received}.\n${this.describe()}`);
    }
  }

  async expectTool(expectation: ToolExpectation): Promise<void> {
    const wanted = describeTool(expectation);
    const state = await this.wait(`the tool ${wanted}`, () => {
      if (this.turnOver()) return expectation.status !== 'running' && this.shownTools(expectation).length > 0 ? ('shown' as const) : ('over' as const);
      if (this.shownTools(expectation).length > 0) return 'shown' as const;
      return expectation.status === 'running' && this.permissions.length > 0 ? ('approval' as const) : undefined;
    });
    if (state === 'approval') {
      throw new Error(`expectTool() cannot find a running command while an approval is pending; answer it with approve() or reject() first.\n${this.describe()}`);
    }
    if (state === 'over') {
      this.assertPromptValid();
      throw new Error(`expectTool() did not find ${wanted}. The turn ended and it shows:\n${this.describe()}`);
    }
    for (const tool of this.shownTools(expectation)) {
      const missing = this.missingEditorEvidence(tool, expectation);
      if (missing !== undefined) throw new Error(`expectTool() found ${wanted}, but ${missing}.\n${this.describe()}`);
    }
  }

  async expectTodos(todos: readonly TodoItem[], control?: Control<readonly TodoItem[]>): Promise<void> {
    const wanted = todos.map(({ title, status }) => `${ACP_TODO_STATUS[status]} ${title}`);
    const shown = (): readonly string[] | undefined => {
      const plan = this.updates.findLast((update) => update.sessionUpdate === 'plan');
      return plan?.sessionUpdate === 'plan' ? plan.entries.map(({ status, content }) => `${status} ${content}`) : undefined;
    };
    const state = await this.wait(describeTodos(todos), () => {
      if (JSON.stringify(shown() ?? []) === JSON.stringify(wanted)) return 'shown' as const;
      return this.turnOver() ? ('over' as const) : undefined;
    });
    if (state === 'shown') return;
    const plan = shown();
    const got = plan === undefined ? 'the editor got no plan in this session' : `the latest plan the editor got lists ${plan.length === 0 ? 'nothing' : plan.join(', ')}`;
    const expected = control?.against.map(({ title, status }) => `${ACP_TODO_STATUS[status]} ${title}`);
    throw mismatch(`expectTodos() wanted ${describeTodos(todos)}, but ${got}.\n${this.describe()}`, !!expected && !!plan && sameRows(plan, expected));
  }

  async expectReply(text: string, evidence?: DriverEvidence): Promise<void> {
    const state = await this.wait(`the reply ${JSON.stringify(text)}`, () => {
      if (repliesOf(this.turnUpdates()).some((reply) => reply.includes(text))) return 'shown' as const;
      return this.turnOver() ? ('over' as const) : undefined;
    });
    if (state === 'over') {
      this.assertPromptValid();
      if (evidence) evidence.observed = 'reply-missing';
      throw new Error(`expectReply() did not find ${JSON.stringify(text)} in an assistant reply. The turn ended and it shows:\n${this.describe()}`);
    }
    const times = repliesOf(this.turnUpdates()).reduce((sum, reply) => sum + reply.split(text).length - 1, 0);
    if (evidence && times > 0) evidence.observed = times > 1 ? 'reply-repeated' : 'reply-found';
    if (times > 1) {
      throw new Error(`expectReply() found ${JSON.stringify(text)} ${times} times in the replies of this turn; it must appear exactly once.\n${this.describe()}`);
    }
  }

  async expectNotice(text: string): Promise<void> {
    const state = await this.wait(`a live notice with ${JSON.stringify(text)}`, () => {
      const found = this.turnUpdates().some((update) => {
        if (update.sessionUpdate === 'notice') {
          return update.title.includes(text) || (update.description ?? '').includes(text);
        }
        if (!this.bare || update.sessionUpdate !== 'agent_message_chunk' || update.content.type !== 'text') {
          return false;
        }
        return update.content.text.includes(text);
      });
      if (found) return 'shown' as const;
      return this.turnOver() ? ('over' as const) : undefined;
    });
    if (state === 'over') {
      this.assertPromptValid();
      throw new Error(`expectNotice() did not find ${JSON.stringify(text)} in a live notice. The turn ended and it shows:\n${this.describe()}`);
    }
  }

  async expectError(text: string): Promise<void> {
    await this.wait(`the turn to fail with ${JSON.stringify(text)}`, () => (this.turnOver() ? true : undefined));
    this.assertPromptValid();
    const turn = this.turn;
    if (turn?.rejection === undefined) {
      const ended =
        turn === undefined
          ? this.restored
            ? "the restored last turn shows none (ACP's session/load replays messages and tool calls, not failures)"
            : 'no turn has started'
          : `the latest turn ended with stop reason ${String(turn.stopReason)}`;
      throw new Error(`expectError() found no failure: ${ended}, and session/prompt did not fail.\n${this.describe()}`);
    }
    const message = property(turn.rejection, 'message');
    if (typeof message === 'string' && message.includes(text)) return;
    throw new Error(`expectError() found the latest turn failed, but not with ${JSON.stringify(text)}; session/prompt failed with: ${reasonOf(turn.rejection)}\n${this.describe()}`);
  }

  expectAbsent(text: string): Promise<void> {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(
        `expectAbsent() needs an idle product, but a turn is running or an approval is pending: until the turn ends, text that has not appeared may still appear. Call waitIdle() first.\n${this.describe()}`,
      );
    }
    const times = repliesOf(this.turnUpdates()).reduce((sum, reply) => sum + reply.split(text).length - 1, 0);
    if (times > 0) throw new Error(`expectAbsent() found ${JSON.stringify(text)} ${times} time(s) in the replies of the latest turn.\n${this.describe()}`);
    return Promise.resolve();
  }

  async close(): Promise<void> {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`The scenario ended while a turn was running or an approval was pending; end it with waitIdle().\n${this.describe()}`);
    }
    await this.closeEditor();
  }

  async quitDuringTurn(): Promise<void> {
    await this.closeEditor();
  }

  private async closeEditor(): Promise<void> {
    if (this.proc.exit() !== undefined) throw new Error(`kimi acp exited before the editor closed it.\n${this.describe()}`);
    this.proc.stdin.end();
    let exit;
    try {
      exit = await until('kimi acp to exit after its input closed', () => this.proc.exit(), { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`kimi acp did not exit after its input closed.\n${this.describe()}`, { cause });
    }
    const running = [...this.spawned.values()].filter((terminal) => terminal.exit === undefined);
    for (const terminal of this.spawned.values()) this.killCommand(terminal);
    const problems = [
      ...(this.sessionProblem ? [this.sessionProblem] : []),
      ...(exit.code === 0 ? [] : [`kimi acp exited with code ${String(exit.code)} and signal ${String(exit.signal)}.`]),
      ...(this.garbage.length === 0 ? [] : [`kimi acp wrote ${this.garbage.length} line(s) to stdout that are not JSON-RPC messages:\n${this.garbage.join('\n')}`]),
      ...(this.unhandled.length === 0 ? [] : [`The agent called method(s) the editor does not implement: ${[...new Set(this.unhandled)].join(', ')}.`]),
      ...(this.outside.length === 0 ? [] : [`The agent asked the editor to write outside the test home: ${this.outside.join(', ')}.`]),
      ...(running.length === 0 ? [] : [`${running.length} terminal command(s) were still running when the scenario ended.`]),
    ];
    if (problems.length > 0) throw new Error(`${problems.join('\n')}\n${this.describe()}`);
  }

  async kill(): Promise<void> {
    for (const terminal of this.spawned.values()) this.killCommand(terminal);
    for (const pending of this.permissions.splice(0)) pending.answer({ outcome: { outcome: 'cancelled' } });
    if (this.proc.exit() === undefined) await this.proc.forceKill();
  }

  processId(): number | undefined {
    return this.proc.exited ? undefined : this.proc.pid;
  }

  async networkViolations(): Promise<readonly string[]> {
    return (await Promise.all([this.proc, ...this.signInTerminals].map((child) => child.networkViolations()))).flat();
  }

  frame(): Promise<Frame> {
    const recorded = this.droppedWireLines + this.wire.length;
    const fresh = Math.min(recorded - this.framedWireLines, this.wire.length);
    this.framedWireLines = recorded;
    const messages = fresh === 0 ? ['（没有）'] : this.wire.slice(-fresh).map(clipLine);
    return Promise.resolve({
      kind: 'text',
      text: [...this.editorView(), '', '上一帧之后，编辑器和 agent 之间新增的 JSON-RPC 消息（-> 编辑器发出，<- agent 发来）：', ...messages].join('\n'),
    });
  }

  mark(label: string): Promise<void> {
    this.wireLog?.recorder.mark(label);
    return Promise.resolve();
  }

  async recordings(): Promise<readonly Recording[]> {
    const { wireLog } = this;
    if (wireLog === undefined) return [];
    await wireLog.recorder.save(wireLog.file);
    return [{ name: basename(wireLog.file), path: wireLog.file, contentType: REPLAY_TYPES.wire, startedAt: wireLog.recorder.startedAt }];
  }

  diagnostics(): Promise<readonly Diagnostic[]> {
    const exit = this.proc.exit();
    const dropped = this.droppedWireLines === 0 ? [] : [`(${this.droppedWireLines} earlier message(s) are not kept)`];
    return Promise.resolve([
      { name: 'acp-messages', body: [...dropped, ...this.wire].join('\n') },
      {
        name: 'acp-session',
        body: [
          exit === undefined ? 'kimi acp is still running' : `kimi acp exited with code ${String(exit.code)} and signal ${String(exit.signal)}`,
          `stdout lines that are not JSON-RPC: ${JSON.stringify(this.garbage)}`,
          `methods without a handler: ${JSON.stringify(this.unhandled)}`,
          `stderr:\n${this.proc.stderrTail() === '' ? '(empty)' : this.proc.stderrTail()}`,
        ].join('\n'),
      },
    ]);
  }

  private stream(): { readable: ReadableStream<AnyMessage>; writable: WritableStream<AnyMessage> } {
    let partial = '';
    const readable = new ReadableStream<AnyMessage>({
      start: (controller) => {
        this.proc.onOutput((text) => {
          const lines = (partial + text).split('\n');
          partial = lines.pop() ?? '';
          for (const line of lines) {
            const message = this.received(line);
            if (message !== undefined) controller.enqueue(message);
          }
        });
        void this.proc.closed.then(() => {
          if (partial.trim() !== '') {
            this.garbage.push(partial);
            this.wireLog?.recorder.text('agent', partial);
          }
          controller.close();
        });
      },
    });
    const writable = new WritableStream<AnyMessage>({
      write: (message) => {
        const line = JSON.stringify(message);
        this.wireLog?.recorder.message('editor', line);
        this.record(`-> ${line}`);
        if ('method' in message && message.method === methods.agent.session.prompt) {
          this.sentPrompts += 1;
          if (this.turn && 'id' in message) this.turn.requestId = message.id;
        }
        if (!('method' in message)) {
          this.answered.add(message.id);
          if ('result' in message) this.served.add(message.id);
        }
        this.proc.stdin.write(`${line}\n`);
      },
    });
    return { readable, writable };
  }

  private received(line: string): AnyMessage | undefined {
    if (line.trim() === '') return undefined;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      message = undefined;
    }
    if (typeof message !== 'object' || message === null || !('jsonrpc' in message)) {
      this.garbage.push(line);
      this.wireLog?.recorder.text('agent', line);
      return undefined;
    }
    this.wireLog?.recorder.message('agent', line);
    this.record(`<- ${line}`);
    const method = property(message, 'method');
    if (typeof method === 'string') {
      if (method === methods.client.session.update) this.receivedUpdates += 1;
      if (!this.handled.has(method)) this.unhandled.push(method);
      this.trace(method, property(message, 'params'), property(message, 'id'));
    } else if (this.turn?.requestId !== undefined && this.turn.requestId === property(message, 'id')) {
      this.turn.responseAt = this.timeline.length;
    }
    return message as AnyMessage;
  }

  private trace(method: string, params: unknown, id: unknown): void {
    if (property(params, 'sessionId') !== this.sessionId) return;
    if (method === methods.client.session.update) {
      const update = property(params, 'update');
      const tool = property(update, 'toolCallId');
      const status = property(update, 'status');
      if (typeof tool === 'string') this.timeline.push({ tool, stage: cardStage(update), settled: status === 'completed' || status === 'failed' });
      return;
    }
    const path = property(params, 'path');
    if (typeof path !== 'string' || (typeof id !== 'string' && typeof id !== 'number')) return;
    if (method === methods.client.fs.readTextFile) this.timeline.push({ read: normalize(path), request: id });
    if (method === methods.client.fs.writeTextFile) this.timeline.push({ write: normalize(path), request: id });
  }

  private record(line: string): void {
    this.wire.push(line);
    if (this.wire.length <= WIRE_LOG_LINES) return;
    this.wire.shift();
    this.droppedWireLines += 1;
  }

  private async readTextFile({ path, line, limit }: ReadTextFileRequest): Promise<{ content: string }> {
    if (!isAbsolute(path)) throw RequestError.invalidParams(undefined, `fs/read_text_file needs an absolute path, got ${path}`);
    let content: string;
    try {
      content = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw RequestError.resourceNotFound(path);
      throw RequestError.internalError(undefined, reasonOf(error));
    }
    const first = Math.max(line ?? 1, 1) - 1;
    const last = limit === null || limit === undefined ? undefined : first + limit;
    return { content: content.split('\n').slice(first, last).join('\n') };
  }

  private async writeTextFile({ path, content }: WriteTextFileRequest): Promise<Record<string, never>> {
    const target = normalize(path);
    if (!target.startsWith(`${this.home.root}${sep}`)) {
      this.outside.push(target);
      throw RequestError.invalidParams(undefined, `the editor only writes inside the test home, not ${target}`);
    }
    try {
      await writeFile(target, content);
    } catch (error) {
      throw RequestError.internalError(undefined, reasonOf(error));
    }
    return {};
  }

  private async createTerminal(params: CreateTerminalRequest): Promise<{ terminalId: string }> {
    const terminalId = `terminal-${this.spawned.size + 1}`;
    const log = join(this.home.root, `${terminalId}.log`);
    const requested = Object.fromEntries((params.env ?? []).map(({ name, value }) => [name, value]));
    const output = await open(log, 'w');
    let child: ChildProcess;
    let exited: Promise<TerminalExitStatus>;
    try {
      child = spawn(params.command, params.args ?? [], {
        cwd: params.cwd ?? this.home.workspace,
        env: { ...kimiCliEnv(this.home), ...requested },
        stdio: ['ignore', output.fd, output.fd],
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
      exited = new Promise((resolve) => {
        child.once('exit', (exitCode, signal) => {
          resolve({ exitCode, signal });
        });
      });
      await this.started(child);
    } catch (error) {
      throw RequestError.internalError(undefined, `the editor could not start ${params.command}: ${reasonOf(error)}`);
    } finally {
      await output.close();
    }
    if (child.pid === undefined) throw RequestError.internalError(undefined, `the editor could not start ${params.command}: no process id`);
    const terminal: Terminal = { command: params.args?.[1], log, limit: params.outputByteLimit ?? undefined, pid: child.pid, exited, exit: undefined };
    void exited.then((status) => {
      terminal.exit = status;
    });
    this.spawned.set(terminalId, terminal);
    this.terminals.set(terminalId, terminal);
    return { terminalId };
  }

  private started(child: ChildProcess): Promise<void> {
    return new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', () => {
        resolve();
      });
    });
  }

  private terminal(terminalId: string): Terminal {
    const terminal = this.terminals.get(terminalId);
    if (terminal === undefined) throw RequestError.invalidParams(undefined, `the editor has no terminal ${terminalId}`);
    return terminal;
  }

  private async terminalOutput(terminalId: string): Promise<TerminalOutputResponse> {
    const terminal = this.terminal(terminalId);
    const { text, truncated } = tailOf(await readFile(terminal.log), terminal.limit);
    return { output: text, truncated, ...(terminal.exit === undefined ? {} : { exitStatus: terminal.exit }) };
  }

  private killCommand(terminal: Terminal): void {
    if (terminal.exit === undefined) {
      killProcessTree(terminal.pid);
      return;
    }
    if (process.platform === 'win32') return;
    try {
      process.kill(-terminal.pid, 'SIGKILL');
    } catch {
      return;
    }
  }

  private async answerPermission(verb: string, optionId: string): Promise<void> {
    const pending = await this.wait('an approval request', () => this.permissions[0] ?? (this.turnOver() ? null : undefined));
    if (pending === null) {
      this.assertPromptValid();
      throw new Error(`${verb} found no approval: the turn ended without asking for one.\n${this.describe()}`);
    }
    if (asksQuestion(pending)) throw new Error(`${verb} found no approval: ${QUESTION_PENDING}.\n${this.describe()}`);
    if (reviewsPlan(pending)) throw new Error(`${verb} found no approval: ${PLAN_REVIEW_PENDING}.\n${this.describe()}`);
    const offered = Object.fromEntries(pending.params.options.map((option) => [option.optionId, option.kind]));
    const expected = Object.entries(PERMISSION_OPTIONS);
    if (Object.keys(offered).length !== expected.length || expected.some(([id, kind]) => offered[id] !== kind)) {
      throw new Error(`${verb} got an approval request with unexpected options: ${JSON.stringify(pending.params.options)}`);
    }
    this.permissions.shift();
    pending.answer({ outcome: { outcome: 'selected', optionId } });
    await this.wait('the answer to the approval request to be sent', () => (this.answered.has(pending.requestId) ? true : undefined));
  }

  private async pendingPlanReview(verb: string): Promise<PendingPermission> {
    const pending = await this.wait('a plan review', () => this.permissions[0] ?? (this.turnOver() ? null : undefined));
    if (pending === null) {
      this.assertPromptValid();
      throw new Error(`${verb} found no plan review: the turn ended without asking for one.\n${this.describe()}`);
    }
    if (asksQuestion(pending)) throw new Error(`${verb} found no plan review: ${QUESTION_PENDING}.\n${this.describe()}`);
    if (!reviewsPlan(pending)) throw new Error(`${verb} found no plan review: ${APPROVAL_PENDING}.\n${this.describe()}`);
    if (!planOptionsShaped(pending.params.options)) throw new Error(`${verb} got a plan review with unexpected options: ${JSON.stringify(pending.params.options)}\n${this.describe()}`);
    return pending;
  }

  private async answerPlanReview(pending: PendingPermission, optionId: string): Promise<void> {
    this.permissions.shift();
    pending.answer({ outcome: { outcome: 'selected', optionId } });
    await this.wait('the answer to the plan review to be sent', () => (this.answered.has(pending.requestId) ? true : undefined));
  }

  private async pendingQuestion(verb: string): Promise<PendingPermission> {
    const pending = await this.wait('a question', () => this.permissions[0] ?? (this.turnOver() ? null : undefined));
    if (pending === null) {
      this.assertPromptValid();
      throw new Error(`${verb} found no question: the turn ended without asking one.\n${this.describe()}`);
    }
    if (!asksQuestion(pending)) throw new Error(`${verb} found no question: ${APPROVAL_PENDING}.\n${this.describe()}`);
    const { options } = pending.params;
    const answers = options.slice(0, -1);
    const skip = options.at(-1);
    const shaped =
      answers.length > 0 &&
      answers.every((option) => QUESTION_OPTION.test(option.optionId) && option.kind === 'allow_once') &&
      skip?.optionId === QUESTION_SKIP.optionId &&
      skip.name === QUESTION_SKIP.name &&
      skip.kind === QUESTION_SKIP.kind;
    if (!shaped) throw new Error(`${verb} got a question with unexpected options: ${JSON.stringify(options)}\n${this.describe()}`);
    return pending;
  }

  private askedQuestions(pending: PendingPermission): readonly string[] {
    const { toolCallId } = pending.params.toolCall;
    const asked = toolsOf(this.turnUpdates()).find((tool) => tool.id === toolCallId)?.questions ?? [];
    if (asked.length === 0) {
      throw new Error(`answer() got a question for tool call ${toolCallId}, but the agent asked it before showing that tool call with its questions.\n${this.describe()}`);
    }
    if (pending.form !== undefined && pending.form.message !== asked.join('\n')) {
      throw new Error(`The form reads ${JSON.stringify(pending.form.message)}, but the model asked ${JSON.stringify(asked)}.\n${this.describe()}`);
    }
    return asked;
  }

  private async answerOneByOne(first: PendingPermission, asked: readonly string[], options: readonly string[]): Promise<void> {
    for (const [index, option] of options.entries()) {
      const pending = index === 0 ? first : await this.pendingQuestion('answerEach()');
      const shown = toolCallText(pending);
      if (!shown.includes(asked[index]!)) {
        throw new Error(`answerEach() expected question ${index + 1}, ${JSON.stringify(asked[index])}, but the editor was asked ${JSON.stringify(shown)}.\n${this.describe()}`);
      }
      const offered = pending.params.options.filter((candidate) => candidate.optionId !== QUESTION_SKIP.optionId);
      const choice = offered.find((candidate) => candidate.name === option);
      if (choice === undefined) {
        throw new Error(`answerEach() found no single choice ${JSON.stringify(option)} at question ${index + 1}. It offers: ${offered.map(({ name }) => JSON.stringify(name)).join(', ')}.\n${this.describe()}`);
      }
      await this.answerQuestion(pending, choice.optionId, undefined);
    }
  }

  private async answerQuestion(pending: PendingPermission, optionId: string, answers: readonly (readonly string[])[] | Readonly<Record<string, string>> | undefined): Promise<void> {
    this.permissions.shift();
    const { toolCallId } = pending.params.toolCall;
    this.questionReplies.set(toolCallId, pending.requestId);
    this.questionsAnswered.set(toolCallId, (this.questionsAnswered.get(toolCallId) ?? 0) + 1);
    if (pending.form === undefined) pending.answer({ outcome: { outcome: 'selected', optionId } });
    else pending.form.submit(filledForm(pending.form, answers));
    await this.wait('the answer to the question to be sent', () => (this.answered.has(pending.requestId) ? true : undefined));
  }

  private missingEditorEvidence(tool: ToolView, expectation: ToolExpectation): string | undefined {
    if (expectation.name === 'TaskOutput' || expectation.status === 'rejected' || this.replayedTurn() || this.bare) return undefined;
    if (expectation.name === 'AskUserQuestion') {
      const reply = this.questionReplies.get(tool.id);
      return reply !== undefined && this.served.has(reply) ? undefined : 'the editor never answered a question for it';
    }
    if (expectation.name === 'Bash') return this.missingTerminalEvidence(tool, expectation);
    if (expectation.status !== 'done') return undefined;
    const path = normalize(join(this.home.workspace, expectation.target));
    const access = expectation.name === 'Read' ? 'read' : 'write';
    const turnStart = this.turn?.timeline ?? this.timeline.length;
    if (editorServedFile({ timeline: this.timeline, served: this.served, turnStart, tool: tool.id, access, path })) return undefined;
    return access === 'read'
      ? 'the agent did not get the file from the editor with fs/read_text_file in this turn before that tool finished'
      : 'the agent did not send the file to the editor with fs/write_text_file in this turn before that tool finished';
  }

  private missingTerminalEvidence(tool: ToolView, expectation: TargetedToolExpectation): string | undefined {
    const foreign = tool.terminals.filter((id) => !this.spawned.has(id));
    if (foreign.length > 0) return `it refers to terminal(s) the editor never created: ${foreign.join(', ')}`;
    if (expectation.status !== 'done') return undefined;
    const ran = tool.terminals.flatMap((id) => this.spawned.get(id) ?? []);
    if (ran.length === 0) return 'the agent never asked the editor for a terminal to run it';
    const finished = ran.some((terminal) => terminal.command?.endsWith(expectation.target) === true && terminal.exit?.exitCode === 0);
    return finished ? undefined : 'no terminal the editor ran for it ended that command with exit code 0';
  }

  private shownTools(expectation: ToolExpectation): ToolView[] {
    const output = wantedOutput(expectation);
    return toolsOf(this.turnUpdates()).filter((tool) => {
      if (tool.name !== expectation.name || tool.status !== expectation.status) return false;
      if (expectation.name === 'TaskOutput') {
        const outcome = waitOutcome(expectation);
        return outcome === undefined || tool.shownText.split('\n').some((line) => line.trim() === `${WAIT_STATUS}${ACP_WAIT_STATUS[outcome]}`);
      }
      if (expectation.name === 'AskUserQuestion') return tool.questions.includes(expectation.target);
      if (expectation.name !== 'Bash') return tool.path !== undefined && this.workspacePath(tool.path) === expectation.target;
      if (tool.command !== expectation.target || output === undefined) return tool.command === expectation.target;
      return this.replayedTurn() || this.bare ? tool.shownText.split('\n').some((line) => line.trim() === output) : this.embedsOutput(tool, output);
    });
  }

  private embedsOutput(tool: ToolView, output: string): boolean {
    return tool.embedded.some((id) => {
      const terminal = this.spawned.get(id);
      if (terminal?.command === undefined || tool.command === undefined || !terminal.command.endsWith(tool.command)) return false;
      return readFileSync(terminal.log, 'utf8')
        .split('\n')
        .some((line) => line.trim() === output);
    });
  }

  private workspacePath(path: string): string {
    return relative(this.home.workspace, normalize(path)).split(sep).join('/');
  }

  private assertIdle(verb: string): void {
    if (!this.turnOver() || this.permissions.length > 0) {
      throw new Error(`${verb} needs an idle product, but a turn is running or an approval is pending.\n${this.describe()}`);
    }
  }

  private async configOption(verb: string, category: string): Promise<SessionConfigOption> {
    await this.wait('the agent to send every session/update it announced', () => (this.decodedUpdates >= this.receivedUpdates ? true : undefined));
    const option = this.configOptions().find((candidate) => candidate.category === category);
    if (option === undefined) {
      throw new Error(`${verb} found no session config option of category ${category}: the agent offers ${JSON.stringify(this.configOptions().map((candidate) => candidate.id))}.\n${this.describe()}`);
    }
    return option;
  }

  private async setConfigOption(verb: string, option: SessionConfigOption, value: string): Promise<void> {
    const mark = this.updates.length;
    const answered = await this.response(
      `the agent to set ${option.id} to ${value}`,
      this.connection.agent.request(methods.agent.session.setConfigOption, { sessionId: this.sessionId, configId: option.id, value }),
    );
    const set = (options: readonly SessionConfigOption[]): boolean => options.some((candidate) => candidate.id === option.id && candidate.currentValue === value);
    if (!set(answered.configOptions)) {
      throw new Error(`${verb} set ${option.id} to ${value}, but the agent answered with ${JSON.stringify(answered.configOptions)}.\n${this.describe()}`);
    }
    await this.wait('the agent to send every session/update it announced', () => (this.decodedUpdates >= this.receivedUpdates ? true : undefined));
    const reported = this.updates.slice(mark).some((update) => update.sessionUpdate === 'config_option_update' && set(update.configOptions));
    if (!reported) {
      throw new Error(`${verb} set ${option.id} to ${value}, but the agent never reported it with config_option_update.\n${this.describe()}`);
    }
  }

  private configOptions(): readonly SessionConfigOption[] {
    const reported = this.updates.findLast((update) => update.sessionUpdate === 'config_option_update');
    return reported?.sessionUpdate === 'config_option_update' ? reported.configOptions : this.openedConfig;
  }

  private sessionMode(): string | undefined {
    const reported = this.updates.findLast((update) => update.sessionUpdate === 'current_mode_update');
    return reported?.sessionUpdate === 'current_mode_update' ? reported.currentModeId : this.openedMode;
  }

  private availableCommands(): readonly string[] | undefined {
    const published = this.updates.findLast((update) => update.sessionUpdate === 'available_commands_update');
    return published?.sessionUpdate === 'available_commands_update' ? published.availableCommands.map((command) => command.name) : undefined;
  }

  private turnUpdates(): readonly SessionUpdate[] {
    if (this.turn !== undefined) return this.updates.slice(this.turn.updates);
    const lastUserMessage = this.updates.findLastIndex((update) => update.sessionUpdate === 'user_message_chunk');
    return lastUserMessage < 0 ? [] : this.updates.slice(lastUserMessage + 1);
  }

  private replayedTurn(): boolean {
    return this.restored && this.turn === undefined;
  }

  private turnOver(): boolean {
    return this.turn === undefined || (this.turn.done && this.decodedUpdates >= this.receivedUpdates);
  }

  private assertPromptValid(): void {
    const rejection = this.turn?.rejection;
    if (rejection === undefined) return;
    const code = property(rejection, 'code');
    if (typeof code === 'number' && code !== INVALID_REQUEST && code !== INVALID_PARAMS && code !== RESOURCE_NOT_FOUND) return;
    throw new Error(`The agent refused session/prompt as invalid: ${reasonOf(rejection)}\n${this.describe()}`);
  }

  private async failureOf(label: string, request: Promise<unknown>): Promise<string | undefined> {
    const settled: { done: boolean; failure?: string } = { done: false };
    void request.then(
      () => {
        settled.done = true;
      },
      (error: unknown) => {
        settled.failure = `${reasonOf(error)} ${JSON.stringify(error)}`;
        settled.done = true;
      },
    );
    await this.wait(label, () => (settled.done ? true : undefined));
    return settled.failure;
  }

  private async response<T>(label: string, request: Promise<T>): Promise<T> {
    const settled: { done: boolean; value?: T; error?: unknown } = { done: false };
    void request.then(
      (value) => {
        settled.value = value;
        settled.done = true;
      },
      (error: unknown) => {
        settled.error = error;
        settled.done = true;
      },
    );
    await this.wait(label, () => (settled.done ? true : undefined));
    if (settled.error !== undefined) throw new Error(`The test waited for ${label}, but the request failed: ${reasonOf(settled.error)}\n${this.describe()}`);
    return settled.value as T;
  }

  private async wait<T>(label: string, check: () => T | undefined): Promise<T> {
    let outcome: { readonly value: T } | { readonly halted: true };
    try {
      outcome = await until(
        label,
        () => {
          if (this.sessionProblem) return { halted: true as const };
          const value = check();
          if (value !== undefined) return { value };
          return this.proc.exit() === undefined ? undefined : { halted: true as const };
        },
        { timeoutMs: TIMEOUTS.server },
      );
    } catch (cause) {
      const unparsed = this.receivedUpdates - this.decodedUpdates;
      const schema =
        this.turn?.done === true && unparsed > 0
          ? `\n${unparsed} session/update notification(s) did not pass the SDK's schema, so the editor never saw the turn as finished.`
          : '';
      throw new Error(`${reasonOf(cause)}${schema}\n${this.describe()}`, { cause });
    }
    if (this.sessionProblem) throw new Error(this.sessionProblem);
    if ('halted' in outcome) throw new Error(`kimi acp exited while the test waited for ${label}.\n${this.describe()}`);
    return outcome.value;
  }

  private editorView(): string[] {
    const turn = this.turn;
    if (turn === undefined) return ['ACP 没有界面。还没有开始回合：用户还没发过提示词。'];
    const updates = this.turnUpdates();
    const tools = new Map(toolsOf(updates).map((tool) => [tool.id, tool]));
    const named = (tool: ToolView): string => {
      const target = tool.command ?? (tool.path === undefined ? tool.questions[0] : this.workspacePath(tool.path));
      return target === undefined ? tool.name : `${tool.name}${quote(target)}`;
    };
    const describeEntry = (entry: Entry): string => {
      if (entry.kind === 'reply') return `回复：${entry.text}`;
      const tool = tools.get(entry.id);
      if (tool === undefined) return `工具：${entry.id}`;
      return `工具：${named(tool)}，${tool.status === undefined ? '状态未知' : TOOL_STATUS_WORDS[tool.status]}`;
    };
    const approvals = this.permissions.map((pending) => {
      const tool = tools.get(pending.params.toolCall.toolCallId);
      return `等用户回答的${asksQuestion(pending) ? '问题' : '审批'}：${tool === undefined ? (pending.params.toolCall.title ?? pending.params.toolCall.toolCallId) : named(tool)}`;
    });
    const state = !turn.done ? '进行中' : turn.rejection === undefined ? `已结束（stopReason: ${String(turn.stopReason)}）` : `失败：${reasonOf(turn.rejection)}`;
    return ['ACP 没有界面。下面是编辑器这一侧在本回合收到的内容：', `用户：${turn.prompt}`, ...entriesOf(updates).map(describeEntry), ...approvals, `回合：${state}`];
  }

  private describe(): string {
    const updates = this.turnUpdates();
    const tools = toolsOf(updates).map((tool) => {
      const target = tool.command ?? (tool.path === undefined ? (tool.questions[0] ?? '(no target yet)') : this.workspacePath(tool.path));
      return `- ${tool.name} on ${JSON.stringify(target)}: ${tool.status ?? 'not finished'}`;
    });
    const rejection = this.turn?.rejection;
    return [
      `Tools in this turn:\n${tools.length === 0 ? '(none)' : tools.join('\n')}`,
      `Replies in this turn: ${JSON.stringify(repliesOf(updates))}`,
      ...(rejection === undefined ? [] : [`session/prompt failed: ${reasonOf(rejection)}`]),
      `Pending approvals and questions: ${this.permissions.length}`,
      `session/update notifications: ${this.receivedUpdates} received, ${this.decodedUpdates} passed the SDK's schema, ${this.updates.length} in the current session`,
      `Last messages:\n${this.wire.slice(-RECENT_WIRE_LINES).join('\n')}`,
      `stderr:\n${this.proc.stderrTail() === '' ? '(empty)' : this.proc.stderrTail()}`,
    ].join('\n');
  }
}

export async function startAcp({ home, reopen, variant, editorMcpServers, kimiAccount }: SurfaceLaunch): Promise<SurfaceDriver<'acp'>> {
  const env = productEnv(home, kimiAccount);
  const browser = kimiAccount === undefined ? undefined : await standInBrowser(home.root);
  if (browser !== undefined) Object.assign(env, browser.env(env));
  const wireLog = recordMode() === 'off' ? undefined : { recorder: new WireRecorder(), file: join(home.root, `acp-${reopen?.launch ?? 1}.jsonl`) };
  const proc = TestProcess.start({
    label: 'kimi acp',
    command: kimiCliCommand(),
    args: ['acp'],
    cwd: home.workspace,
    env,
    logDir: home.root,
    stdin: true,
    fetchStubs: offlineStubs(),
  });
  const driver = new AcpDriver(proc, home, variant === 'bare-editor', editorMcpServers ?? [], kimiAccount === undefined ? undefined : { account: kimiAccount, browser, env }, wireLog);
  try {
    await driver.open(reopen?.state.sessionId, reopen?.resume === true ? 'resume' : 'load');
  } catch (error) {
    const diagnostics = await driver.diagnostics();
    await driver.kill();
    throw new StartupFailure(error, diagnostics, undefined, await driver.recordings());
  }
  return driver;
}
