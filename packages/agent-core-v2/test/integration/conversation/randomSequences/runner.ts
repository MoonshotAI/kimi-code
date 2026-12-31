import { rm } from 'node:fs/promises';
import { PassThrough, Readable } from 'node:stream';

import * as fc from 'fast-check';
import { estimateMessageTokens } from '@moonshot-ai/core/llm/context-usage';
import type { ContentPart, Message, ToolDescription } from '@moonshot-ai/core/llm/message';
import { contentsOf } from '@moonshot-ai/core/llm/requester';
import { ONE_PIXEL_PNG_BASE64, startFakeMcpHttpServer, type FakeMcpHttpServer, type FakeMcpTool } from '@moonshot-ai/testkit/fixtures';
import {
  createFakeModel,
  httpError,
  messageProblems,
  remindersIn,
  say,
  withoutReminders,
  type FakeModel,
  type Hold,
  type BuiltInLaneName,
  type CacheBreakOptions,
  type CacheBreakPart,
  type PromptBoundary,
  type Lane,
  type ModelRequest,
  type RequestFacts,
  type Step,
} from '@moonshot-ai/testkit/model';

import { stubSkill } from '../../../features/skill/catalog/stubs';
import { vi } from 'vitest';

import { appService, createCommandRunner, execEnvServices, mcpServices, MOCK_PROVIDER, permissionRulesServices, skillServices, type TestAgentContext, type TestAgentOptions, openTestAgent } from '../../../harness';
import { RESUMED_AGENT_COMPACTED } from '../../../harness/resume-twin';
import { shapeTool, toolResultCombinations, WRITE_NOTE } from '../../../harness/toolResultShapes';
import type { RecordedEventEntry } from '../../../snapshot/events';
import { renderCompactionInstruction } from '#/features/compaction/compactionInstruction';
import {
  findLatestCommittedAssistantIndex,
  projectCompactionBoundaryMessages,
} from '#/features/compaction/compactionBoundary';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import {
  type CompactionCut,
  fullCompactionObservedMaxContextTokensByModelKey,
  planCompactionCut,
  shrinkCompactionHistoryAfterOverflow,
} from '#/features/compaction/fullCompactionService';
import { RuntimeCompactionStrategy } from '#/features/compaction/strategy';
import { protocolKeepsUnsignedThinking } from '#/features/providerCatalog/catalog/protocol/protocol-base';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import type { HookResult } from '#/features/externalHooks/internal/types';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { shouldKeepUnsignedThinking } from '#/features/tokenCounting/agent/tokenCounting';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { IHostClock } from '#/os/interface/hostClock';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { QuestionRequest, QuestionResult } from '#/features/interaction/question';
import type { AgentToolResultData } from '#/agent/toolExecutor/toolResult';
import { normalizeLegacyTurnSteerRecords } from '#/wire/human';
import type { WireRecord } from '#/wire/record';
import { flattenChain } from '#/wire/tree/fork';

import { breakpointFindings } from './anthropicBreakpoints';
import { capturedTools, type CompactedTools } from './compactedTools';
import { LIFECYCLE_HOOKS, TurnLedger, type LifecycleHook } from './lifecycle';
import {
  KNOWN_BUGS,
  UNDO_DROPS_SETTLED_TOOLS,
  UNDO_KEEPS_TURN_REMINDERS,
  type KnownBug,
} from './knownBugs';

export const SHAPE_TOOL = 'Shape';
export const TIMED_TOOL = 'mcp__probe__timed';
export const DENIED_TOOL = 'mcp__probe__denied';
export const QUESTION_TOOL = 'AskUserQuestion';
export const TODO_TOOL = 'TodoList';
export const WRITE_TOOL = 'Write';
export const EXIT_PLAN_TOOL = 'ExitPlanMode';
export const GUARDED_TOOL = 'Guarded';
export const BLOCKED_SHAPE = 'text+noNote';
export const REWRITTEN_SHAPE = 'parts+noNote';

const ANSWERED_QUESTION = 'Which shape should I check next?';
const DISMISSED_QUESTION = 'Should I check another shape?';
export const SKILL = 'shapes';
const SHELL_OUTPUT = 'circle.txt\nsquare.txt\n';
export const BACKGROUND_COMMAND = 'count-shapes';
const BACKGROUND_OUTPUT = 'counted 4 shapes\n';
const KILLED_EXIT_CODE = 143;
export const MCP_SERVER = 'docs';
export const MCP_SEARCH = 'search';
const SIGNATURE_CHECKED_MODELS = { main: 'gemini-3.6-flash', other: 'gemini-3.8-flash' };
/** Under these names the engine treats the models as it does for users; what they can do differs from sequence to sequence. */
const KIMI_MODELS = { main: 'k3.1-pro', other: 'k3.2-flash' };
const MOCK_MODELS = { main: MOCK_PROVIDER.model, other: `${MOCK_PROVIDER.model}-b` };

const HOOKED_EVENTS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse', 'UserPromptSubmit']);
const HOOK_FAILURE: HookResult = { action: 'allow', exitCode: 1, stderr: 'check-shapes.sh: line 3: jq: command not found' };
const HOOK_BLOCK_REASON = 'The hook does not let Guarded check plain text.';
const HOOK_CONTEXT = 'The shapes are in the shapes folder.';
const HOOK_OUTPUT = 'The hook replaced the parts with this summary.';

const CONTEXT_TOO_LONG = 'The request exceeds the maximum context length of the model.';

const SEQUENCE_START = '2026-07-29T04:00:00.000Z';
const DAY_MS = 86_400_000;

const MCP_RECONNECT_TIMEOUT_MS = 10_000;
const STOP_HOOK_TIMEOUT_MS = 5_000;
const TASK_NOTICE_TIMEOUT_MS = 10_000;
const SEQUENCE_DRAIN_TIMEOUT_MS = 120_000;
const SETTLE_ROUNDS = 1000;
const MCP_RECONNECT_DELAYS = { reconnectInitialDelayMs: 10, reconnectMaxDelayMs: 50 };

const LARGE_OUTPUT = Array.from({ length: 120 }, (_, index) => `line ${String(index + 1)}: the listing goes on, so the context fills up quickly.`).join('\n');

export const BASIC_SHAPES = toolResultCombinations();
export const LARGE_SHAPES: Readonly<Record<string, AgentToolResultData>> = {
  large: { output: LARGE_OUTPUT },
  'large+note': { output: LARGE_OUTPUT, note: WRITE_NOTE },
};
export const SHAPES: Readonly<Record<string, AgentToolResultData>> = { ...BASIC_SHAPES, ...LARGE_SHAPES };

interface PendingBreak {
  readonly reason: string;
  readonly part: CacheBreakPart;
  readonly kept?: string;
  readonly since: number;
  readonly sentTo: ReadonlySet<string>;
  readonly declaredFor: Set<string>;
}

interface ThinkingLevelFrom {
  readonly request: number;
  readonly level: string;
}

export type SequenceProvider = 'kimi' | 'openai' | 'openai_responses' | 'anthropic' | 'google-genai';

export interface SequenceConfig {
  readonly provider: SequenceProvider;
  readonly images: boolean;
  readonly thinking: boolean;
  readonly smallWindow: boolean;
  readonly toolLoading: boolean;
  readonly hooks: boolean;
}

export function sequenceModels({ provider, images }: Pick<SequenceConfig, 'provider' | 'images'>): { readonly main: string; readonly other: string } {
  if (provider === 'kimi') return KIMI_MODELS;
  return provider === 'google-genai' && !images ? SIGNATURE_CHECKED_MODELS : MOCK_MODELS;
}

export interface ConversationOptions {
  readonly knownBugs?: 'excluded' | 'checked';
}

export const THINKING_LEVEL = 'high';

const IMAGE_PART: ContentPart = { type: 'image_url', imageUrl: { url: `data:image/png;base64,${ONE_PIXEL_PNG_BASE64}` } };

const TURN_MARKER = /\[turn (\d+)\]/;
const TURN_MARKERS = new RegExp(TURN_MARKER.source, 'g');
const TASK_NOTICE = /<notification [^>]*category="task"/;
const COMPACTION_INSTRUCTION = renderCompactionInstruction({});
const DUPLICATE_MESSAGE = /^messages\[(\d+)\] \(user\) duplicates the previous user message$/;

export type ApprovalAnswer = 'approve' | 'approve for the session' | 'reject' | 'reject with feedback' | 'stop';

export interface TurnScript {
  readonly turn: number;
  readonly text: string;
  readonly steps: readonly Step[];
  readonly answers: readonly ApprovalAnswer[];
}

const RESUMED_AGENT_BREAKS = 'The agent resumed from the wire breaks the prompt cache that the live agent keeps:';
const SETTLED_TOOLS_LOST_BREAK = `the agent resumed from the wire works out its tool list again and sends another one (${UNDO_DROPS_SETTLED_TOOLS.issue} ${UNDO_DROPS_SETTLED_TOOLS.title})`;
const UNDO_BREAK = 'undo removes the last turn from the history';
const COMPACTION_TAIL_BREAK = 'compaction summarizes through the latest assistant reply and leaves the unanswered tail after the summary';

export class SequenceFailure extends Error {
  constructor(step: string, readonly problems: readonly string[]) {
    super([`after ${step}, the checks reported:`, ...problems.map((problem) => `- ${problem}`)].join('\n'));
  }
}

export class SequenceClock implements IHostClock {
  declare readonly _serviceBrand: undefined;
  private time = Date.parse(SEQUENCE_START);

  now(): Date {
    return new Date(this.time);
  }

  timeZone(): string {
    return 'UTC';
  }

  nextDay(): string {
    this.time += DAY_MS;
    return new Date(this.time).toISOString().slice(0, 10);
  }
}

function sequenceHooks(ledger: TurnLedger, epoch: number): NonNullable<TestAgentOptions['hookEngine']> {
  const lifecycle = (event: string, input: Readonly<Record<string, unknown>> | undefined): void => {
    if (LIFECYCLE_HOOKS.has(event)) ledger.onHook(epoch, event as LifecycleHook, input ?? {});
  };
  return {
    trigger: (event, args) => Promise.resolve(hookResults(event, args?.inputData ?? {})),
    triggerBlock: (event, args) => {
      lifecycle(event, args?.inputData);
      return Promise.resolve(undefined);
    },
    fireAndForgetTrigger: (event, args) => {
      lifecycle(event, args?.inputData);
      return Promise.resolve([]);
    },
    hasHooksFor: (event) => HOOKED_EVENTS.has(event) || LIFECYCLE_HOOKS.has(event),
  };
}

function hookResults(event: string, input: Readonly<Record<string, unknown>>): HookResult[] {
  const toolInput = input['toolInput'];
  const shape = typeof toolInput === 'object' && toolInput !== null && 'shape' in toolInput ? toolInput.shape : undefined;
  const guarded = input['toolName'] === GUARDED_TOOL;
  switch (event) {
    case 'PreToolUse':
      return guarded && shape === BLOCKED_SHAPE ? [{ action: 'block', reason: HOOK_BLOCK_REASON }] : [HOOK_FAILURE];
    case 'PostToolUse':
      return guarded && shape === REWRITTEN_SHAPE ? [{ action: 'allow', updatedToolOutput: HOOK_OUTPUT }] : [];
    case 'UserPromptSubmit': {
      const turn = TURN_MARKER.exec(JSON.stringify(input['prompt'] ?? null))?.[1];
      return turn !== undefined && Number(turn) % 2 === 0 ? [{ action: 'allow', additionalContext: HOOK_CONTEXT }] : [HOOK_FAILURE];
    }
    default:
      return [];
  }
}

export class ShellProcesses {
  private readonly running: ((code: number) => void)[] = [];
  private readonly orphaned = new Set<(code: number) => void>();
  private readonly immediate = createCommandRunner(SHELL_OUTPUT);
  private nextPid = 100;

  readonly service: IHostProcessService = {
    _serviceBrand: undefined,
    spawn: (command, args, options) => (args?.some((arg) => arg.includes(BACKGROUND_COMMAND)) === true ? Promise.resolve(this.held()) : this.immediate.spawn(command, args, options)),
  };

  get count(): number {
    return this.running.length;
  }

  get owned(): number {
    return this.running.filter((finish) => !this.orphaned.has(finish)).length;
  }

  orphanRunning(): void {
    for (const finish of this.running) this.orphaned.add(finish);
  }

  finishOldest(): boolean {
    const finish = this.running[0];
    finish?.(0);
    return finish !== undefined;
  }

  private held(): IHostProcess {
    const stdout = new PassThrough();
    let exitCode: number | null = null;
    let exited: (code: number) => void = () => {};
    const done = new Promise<number>((resolve) => {
      exited = resolve;
    });
    const finish = (code: number): void => {
      if (exitCode !== null) return;
      exitCode = code;
      this.running.splice(this.running.indexOf(finish), 1);
      stdout.end(code === 0 ? BACKGROUND_OUTPUT : '');
      exited(code);
    };
    this.running.push(finish);
    this.nextPid += 1;
    return {
      _serviceBrand: undefined,
      pid: this.nextPid,
      get exitCode() {
        return exitCode;
      },
      stdin: new PassThrough(),
      stdout,
      stderr: Readable.from(['']),
      wait: () => done,
      kill: () => {
        finish(KILLED_EXIT_CODE);
        return Promise.resolve();
      },
      dispose: () => {},
    };
  }
}

type McpTools = NonNullable<ReturnType<McpConnectionManager['resolved']>>['tools'];

interface McpConnection {
  readonly server: FakeMcpHttpServer;
  readonly manager: McpConnectionManager;
}

export function mcpToolName(tool: string): string {
  return `mcp__${MCP_SERVER}__${tool}`;
}

export function mcpTool(name: string, description: string): FakeMcpTool {
  return name === MCP_SEARCH
    ? { name, description, inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, reply: 'found 2 pages' }
    : { name, description, inputSchema: { type: 'object', properties: { page: { type: 'string' } }, required: ['page'] }, reply: 'page found' };
}

export function turnText(turn: number, words: string): string {
  return `[turn ${String(turn)}] ${words}`;
}

export function compactionRoleOf(facts: Pick<RequestFacts, 'view'>): BuiltInLaneName | undefined {
  return facts.view.messages.at(-1)?.text.endsWith(COMPACTION_INSTRUCTION) === true ? 'compaction' : undefined;
}

function isTurnRequest(facts: Pick<RequestFacts, 'metadata' | 'view'>): boolean {
  if (facts.metadata?.stepReason === 'compact' || compactionRoleOf(facts) !== undefined) return false;
  const role = facts.metadata?.agentRole;
  return role === undefined || role === 'main';
}

function isNoticeTurnWithoutPrompt(facts: Pick<RequestFacts, 'metadata' | 'view'>): boolean {
  return isTurnRequest(facts) && turnOfRequest(facts) === undefined && facts.view.messages.some((message) => message.role === 'user' && TASK_NOTICE.test(message.text));
}

export function turnOfRequest(facts: Pick<RequestFacts, 'metadata' | 'view'>): number | undefined {
  if (!isTurnRequest(facts)) return undefined;
  for (let index = facts.view.messages.length - 1; index >= 0; index -= 1) {
    const message = facts.view.messages[index];
    if (message?.role !== 'user') continue;
    const marker = [...withoutReminders(message.text).matchAll(TURN_MARKERS)].at(-1);
    if (marker !== undefined) return Number(marker[1]);
  }
  return undefined;
}

// Check the first request before a tool can change the mode during the turn.
export function planModeProblems(request: ModelRequest | undefined, active: boolean): string[] {
  if (request === undefined) return [];
  const notices = request.texts('user').flatMap(remindersIn).filter((text) =>
    text.startsWith('Plan mode is active') || text.startsWith('Plan mode still active') || text.startsWith('Plan mode is no longer active'),
  );
  const last = notices.at(-1);
  const exit = 'Plan mode is no longer active';
  if (last?.startsWith(exit) && notices.at(-2)?.startsWith(exit)) {
    return [`request #${String(request.index)}: the model received consecutive plan exit notices`];
  }
  const toldActive = last !== undefined && !last.startsWith(exit);
  if (toldActive === active) return [];
  return [`request #${String(request.index)}: plan mode is ${active ? 'on' : 'off'} but the latest plan reminder is ${last?.slice(0, 32) ?? 'missing'}`];
}

export function remindersAfterPrompt(request: ModelRequest, prompt: string): readonly string[] | undefined {
  const messages = request.view.messages;
  const at = messages.findLastIndex((message) => message.role === 'user' && message.text.includes(prompt));
  if (at < 0) return undefined;
  const own = messages[at]!.text;
  return [own.slice(own.lastIndexOf(prompt) + prompt.length), ...messages.slice(at + 1).map((message) => message.text)].flatMap(remindersIn);
}

export interface SequenceSetup<S extends object> {
  readonly config: fc.Arbitrary<SequenceConfig>;
  readonly commands: (config: SequenceConfig) => fc.Arbitrary<fc.AsyncCommand<S, Conversation>>[];
  readonly state: (config: SequenceConfig) => S;
  readonly maxCommands: number;
}

export interface Sequence<S extends object> {
  readonly config: SequenceConfig;
  readonly commands: Iterable<fc.AsyncCommand<S, Conversation>>;
}

export interface SeedSummary {
  readonly steps: readonly string[];
  readonly requests: number;
  readonly log: readonly string[];
}

export async function runSeed<S extends object>(
  seed: number,
  setup: SequenceSetup<S>,
  parameters: fc.Parameters<[Sequence<S>]> = {},
  options: ConversationOptions = {},
): Promise<SeedSummary> {
  let summary: SeedSummary = { steps: [], requests: 0, log: [] };
  const sequences = setup.config.chain((config) =>
    fc.record({
      config: fc.constant(config),
      commands: fc.commands(setup.commands(config), { maxCommands: setup.maxCommands, size: 'max' }),
    }),
  );
  await fc.assert(
    fc.asyncProperty(sequences, async ({ config, commands }) => {
      const conversation = await Conversation.start(config, options);
      try {
        await fc.asyncModelRun(() => ({ model: setup.state(config), real: conversation }), commands);
        fc.pre(conversation.model.requests().length > 0);
        await conversation.finish();
        summary = { steps: conversation.steps, requests: conversation.model.promptCache().length, log: conversation.log };
      } finally {
        await conversation.dispose();
      }
    }),
    { ...parameters, seed, numRuns: 1 },
  );
  return summary;
}

export interface FailedSequence<S extends object> {
  readonly config: SequenceConfig;
  readonly commands: readonly fc.AsyncCommand<S, Conversation>[];
  readonly steps: readonly string[];
  readonly problems: readonly string[];
  readonly timedOut: boolean;
}

export interface SeedCheck<S extends object> {
  readonly details: fc.RunDetails<[Sequence<S>]>;
  readonly failure?: FailedSequence<S>;
  readonly notes: readonly string[];
}

class RecordedCommand<S extends object> implements fc.AsyncCommand<S, Conversation> {
  constructor(readonly command: fc.AsyncCommand<S, Conversation>) {}

  check(state: Readonly<S>): boolean {
    return this.command.check(state);
  }

  async run(state: S, conversation: Conversation): Promise<void> {
    conversation.executed.push(this.command);
    await this.command.run(state, conversation);
  }

  toString(): string {
    return this.command.toString();
  }
}

function problemsOf(error: unknown): readonly string[] {
  if (error instanceof SequenceFailure) return error.problems;
  return [error instanceof Error ? error.message : String(error)];
}

export async function checkSeed<S extends object>(
  seed: number,
  setup: SequenceSetup<S>,
  parameters: fc.Parameters<[Sequence<S>]>,
  onHistory?: (records: readonly WireRecord[], reminders: ReadonlyMap<number, string>) => void,
): Promise<SeedCheck<S>> {
  let history: readonly WireRecord[] | undefined;
  let reminders = new Map<number, string>();
  let failure: FailedSequence<S> | undefined;
  let accepting = true;
  const running = new Map<Conversation, SequenceConfig>();
  const sequences = setup.config.chain((config) =>
    fc.record({
      config: fc.constant(config),
      commands: fc.commands(
        setup.commands(config).map((arbitrary) => arbitrary.map((command): fc.AsyncCommand<S, Conversation> => new RecordedCommand(command))),
        { maxCommands: setup.maxCommands, size: 'max' },
      ),
    }),
  );
  const details = await fc.check(
    fc.asyncProperty(sequences, async ({ config, commands }) => {
      const conversation = await Conversation.start(config);
      running.set(conversation, config);
      try {
        await fc.asyncModelRun(() => ({ model: setup.state(config), real: conversation }), commands);
        fc.pre(conversation.model.requests().length > 0);
        // finish() sends comparison prompts. Take the prefix before them, and only
        // release it after the original sequence (including its checks) succeeds.
        if (onHistory) {
          history = await conversation.agent.persistedWireRecords();
          reminders = new Map(conversation.reportedLeftovers);
        }
        await conversation.finish();
      } catch (error) {
        if (accepting && !fc.PreconditionFailure.isFailure(error)) {
          failure = { config, commands: [...conversation.executed] as fc.AsyncCommand<S, Conversation>[], steps: [...conversation.steps], problems: problemsOf(error), timedOut: false };
        }
        throw error;
      } finally {
        await conversation.dispose();
        running.delete(conversation);
      }
    }),
    { ...parameters, seed, numRuns: 1 },
  );
  accepting = false;
  const [hung] = running;
  if (details.failed && failure === undefined && hung !== undefined) {
    const [conversation, config] = hung;
    failure = { config, commands: [...conversation.executed] as fc.AsyncCommand<S, Conversation>[], steps: [...conversation.steps], problems: problemsOf(details.errorInstance), timedOut: true };
  }
  const notes: string[] = [];
  try {
    await vi.waitFor(
      () => {
        if (running.size > 0) throw new Error('a sequence that a time limit cut off is still running');
      },
      { timeout: SEQUENCE_DRAIN_TIMEOUT_MS },
    );
  } catch {
    notes.push(`${String(running.size)} sequence(s) that a time limit cut off were still running ${String(SEQUENCE_DRAIN_TIMEOUT_MS)} ms later`);
  }
  if (!details.failed && history) onHistory?.(history, reminders);
  return failure === undefined ? { details, notes } : { details, failure, notes };
}

export async function replaySequence<S extends object>(setup: SequenceSetup<S>, config: SequenceConfig, commands: readonly fc.AsyncCommand<S, Conversation>[]): Promise<readonly string[]> {
  const conversation = await Conversation.start(config);
  try {
    await fc.asyncModelRun(() => ({ model: setup.state(config), real: conversation }), commands);
    await conversation.finish();
    return [];
  } catch (error) {
    return problemsOf(error);
  } finally {
    await conversation.dispose();
  }
}

export async function runSequence<S extends object>(
  config: SequenceConfig,
  state: S,
  commands: readonly fc.AsyncCommand<S, Conversation>[],
  options: ConversationOptions = {},
): Promise<readonly string[]> {
  const conversation = await Conversation.start(config, options);
  try {
    for (const command of commands) {
      if (!command.check(state)) throw new Error(`${command.toString()} cannot run after ${conversation.steps.join(', ')}`);
      await command.run(state, conversation);
    }
    await conversation.finish();
    return [];
  } catch (error) {
    if (error instanceof SequenceFailure) return error.problems;
    throw error;
  } finally {
    await conversation.dispose();
  }
}

export interface ForkOutcome {
  readonly step: string;
  readonly problems: readonly string[];
}

interface ForkableTurn {
  readonly id: number;
  readonly later: readonly string[];
}

function forkableTurns(records: readonly WireRecord[]): ForkableTurn[] {
  const main = normalizeLegacyTurnSteerRecords(flattenChain(records.filter((record) => record['agentId'] === undefined || record['agentId'] === 'main')));
  const ended = new Set(main.flatMap((record) => (record.type === 'turn.ended' && typeof record['turnId'] === 'number' ? [record['turnId']] : [])));
  const prompts = main.flatMap((record) => (record.type === 'turn.prompt' && typeof record['turnId'] === 'number' ? [{ id: record['turnId'], text: promptText(record) }] : []));
  return prompts.flatMap((prompt, index) =>
    ended.has(prompt.id) ? [{ id: prompt.id, later: prompts.slice(index + 1).map((later) => later.text).filter((text) => TURN_MARKER.test(text)) }] : [],
  );
}

function promptText(record: WireRecord): string {
  const input = record['input'];
  if (typeof input === 'string') return input;
  if (!Array.isArray(input)) return '';
  return input.map((part: unknown) => (typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'text' ? String((part as { text?: unknown }).text) : '')).join('');
}

function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';
}

function isToolImageMessage(sent: ModelRequest['view']['messages'][number] | undefined, results: readonly Message[]): boolean {
  if (sent?.role !== 'user' || sent.text !== 'Attached media from tool result:') return false;
  const images = results.flatMap(message => message.role === 'tool'
    ? message.content.flatMap(part => part.type === 'image_url' ? [part.imageUrl.url] : [])
    : []);
  const attached = sent.parts.slice(1);
  return images.length > 0 && sent.parts[0]?.type === 'text' && attached.length === images.length &&
    attached.every((part, index) => part.type === 'image' && part.url === images[index]);
}

export class Conversation {
  readonly log: string[] = [];
  readonly steps: string[] = [];
  readonly executed: unknown[] = [];
  readonly compactedTools = new Map<number, CompactedTools>();
  private readonly answers: ApprovalAnswer[] = [];
  private readonly endedTurns = new Set<number>();
  private readonly lanes = new Map<number, Lane>();
  private readonly keptReminders = new Set<string>();
  readonly reportedLeftovers = new Map<number, string>();
  private cursor = 0;
  private requestsChecked = 0;
  private breakpointsChecked = 0;
  private compactionsChecked = 0;
  private stopAnswers = 0;
  private pendingBreaks: PendingBreak[] = [];
  readonly planFiles = new Set<string>();
  private readonly thinkingLevels: ThinkingLevelFrom[] = [];
  private readonly declaredThinkingBreaks = new Map<number, Set<string>>();
  private readonly turnsSettlingTools: boolean[] = [];
  private settledToolsUndone = false;
  private readonly reopenProblems: string[] = [];
  private readonly sentAt = new Map<string, number>();
  private readonly forkTexts: string[] = [];

  private constructor(
    readonly model: FakeModel,
    public agent: TestAgentContext,
    private readonly mcp: McpConnection,
    readonly clock: SequenceClock,
    readonly processes: ShellProcesses,
    readonly ledger: TurnLedger,
    private readonly hooks: boolean,
    private readonly options: ConversationOptions,
  ) {}

  static async start(config: SequenceConfig, options: ConversationOptions = {}): Promise<Conversation> {
    const model = createFakeModel({ checkMessages: false, roleOf: compactionRoleOf });
    model.lane('compaction').unscripted({ reply: say('Summary of the conversation so far.') });
    model.route('task notice without a prompt', isNoticeTurnWithoutPrompt).unscripted({ reply: say('The task notice needs nothing more.') });
    const skills = new InMemorySkillCatalog();
    skills.register(stubSkill(SKILL, { description: 'Check the shapes again.', content: '# Shapes\nCall the Shape tool with the shapes the user names.' }));
    const mcp = { server: await startFakeMcpHttpServer({ name: MCP_SERVER, tools: [mcpTool(MCP_SEARCH, 'Search the docs.')] }), manager: new McpConnectionManager({ reconnectRetryEnabled: true, resolveDefaults: () => MCP_RECONNECT_DELAYS }) };
    const clock = new SequenceClock();
    const processes = new ShellProcesses();
    let entries: () => TestAgentContext['snapshots']['entries'] = () => [];
    const ledger = new TurnLedger({ hooks: config.hooks, running: () => processes.owned }, () => entries());
    const agent = await openTestAgent(
      permissionRulesServices([{ decision: 'deny', scope: 'user', pattern: DENIED_TOOL, reason: 'The random sequences deny this tool.' }]),
      skillServices(skills),
      mcpServices({ manager: mcp.manager }),
      execEnvServices({ processRunner: processes.service }),
      appService(IHostClock, clock),
      { model, ...(config.hooks ? { hookEngine: sequenceHooks(ledger, ledger.epoch) } : {}) },
    );
    entries = () => agent.snapshots.entries;
    const modelCapabilities = {
      image_in: config.images,
      video_in: false,
      audio_in: false,
      thinking: config.thinking,
      tool_use: true,
      dynamically_loaded_tools: config.toolLoading,
      ...(config.smallWindow ? { maxContextSize: smallWindowSize(config.provider) } : {}),
    };
    const models = sequenceModels(config);
    const provider = { ...MOCK_PROVIDER, type: config.provider, model: models.main };
    agent.configureRuntimeModel({ ...provider, model: models.other }, modelCapabilities, true);
    agent.configure({ provider, modelCapabilities });
    const loop = agent.get(IAgentLoopService);
    loop.update({ systemPrompt: loop.data().systemPrompt, environmentDisclosure: { cwd: agent.get(ISessionContext).cwd } });
    const tools = agent.get(IAgentToolRegistryService);
    tools.register(shapeTool(SHAPE_TOOL, SHAPES));
    tools.register(shapeTool(TIMED_TOOL, SHAPES));
    tools.register(shapeTool(DENIED_TOOL, {}));
    tools.register(shapeTool(GUARDED_TOOL, SHAPES));
    await mcp.manager.connectAll({ [MCP_SERVER]: { transport: 'http', url: mcp.server.url } });
    if (config.thinking) await agent.rpc.setThinking({ level: THINKING_LEVEL });
    const conversation = new Conversation(model, agent, mcp, clock, processes, ledger, config.hooks, options);
    conversation.observeAutomaticCompaction();
    conversation.steps.push(describeConfig(config));
    return conversation;
  }

  get stops(): number {
    return this.stopAnswers;
  }

  excludes(bug: KnownBug): boolean {
    return this.options.knownBugs !== 'checked' && KNOWN_BUGS.includes(bug);
  }

  turnRequests(turn: number, since: number): readonly ModelRequest[] {
    return this.model.requests(`turn ${String(turn)}`).filter((request) => request.index >= since);
  }

  private requestTurn(facts: RequestFacts): number | undefined {
    const marked = turnOfRequest(facts);
    if (!isTurnRequest(facts) || !this.compactedTools.size) return marked;
    const last = this.model.requests().at(-1);
    const capture = last && this.compactedTools.get(last.index);
    if (!capture) return marked;
    const turn = Number(/^turn (\d+)$/.exec(capture.lane)?.[1]);
    if ((this.lanes.get(turn)?.pending ?? 0) === 0 || (marked !== undefined && marked >= turn)) return marked;
    return turn;
  }

  laneOf(turn: number): Lane {
    let lane = this.lanes.get(turn);
    if (lane === undefined) {
      lane = this.model.route(`turn ${String(turn)}`, (facts) => this.requestTurn(facts) === turn);
      lane.unscripted({ reply: say(`Turn ${String(turn)} needs nothing more.`) });
      this.lanes.set(turn, lane);
    }
    return lane;
  }

  private expectUndoBreak(kept: string): void {
    const models = new Set(this.model.promptCache().flatMap((entry) => (entry.model === undefined ? [] : [entry.model])));
    const sentTo = new Set([...models].filter((model) => this.lastMainRequest(model)?.view.messages.some((message) => message.text.includes(kept)) === true));
    this.pendingBreaks.push({ reason: UNDO_BREAK, part: 'history', kept, since: this.model.requests().length, sentTo, declaredFor: new Set() });
  }

  sending(text: string): void {
    this.sentAt.set(text, this.model.requests().length);
  }

  async prompt(script: TurnScript, image = false): Promise<void> {
    this.declarePendingBreaks();
    this.ledger.act();
    this.sending(script.text);
    this.laneOf(script.turn).script(...script.steps);
    this.answers.push(...script.answers);
    await this.agent.rpc.prompt({ input: image ? [{ type: 'text', text: script.text }, IMAGE_PART] : [{ type: 'text', text: script.text }] });
  }

  async activateSkill(script: TurnScript): Promise<void> {
    this.declarePendingBreaks();
    this.ledger.act();
    this.sending(script.text);
    this.laneOf(script.turn).script(...script.steps);
    this.answers.push(...script.answers);
    await this.agent.rpc.activateSkill({ name: SKILL, args: script.text });
  }

  async undo(prompt: string, breaks: boolean): Promise<void> {
    if (this.excludes(UNDO_KEEPS_TURN_REMINDERS)) {
      const reminders = this.model.requests().map((request) => remindersAfterPrompt(request, prompt)).findLast((found) => found !== undefined) ?? [];
      for (const reminder of reminders) this.keptReminders.add(reminder);
    }
    while (this.handleNextEntry());
    const sent = this.model.requests().length;
    this.ledger.act();
    await this.agent.rpc.undoHistory({ count: 1 });
    if (this.turnsSettlingTools.pop() === true) this.settledToolsUndone = true;
    const answersKeptWork = this.loop().snapshot().hasPendingRequests;
    if (breaks || answersKeptWork) this.expectUndoBreak(prompt);
    if (!answersKeptWork) return;
    if (this.model.requests().length > sent) {
      throw new Error(`the engine sent request #${String(sent)} for the work it kept for the next prompt before the runner declared the break that the undo makes`);
    }
    this.log.push('  the undo let the engine answer the work it kept for the next prompt');
    this.declarePendingBreaks();
    await this.settle();
  }

  async changeMcpTools(change: (server: FakeMcpHttpServer) => void, done: (tools: McpTools) => boolean): Promise<void> {
    const changed = new Promise<void>((resolve) => {
      const stop = this.mcp.manager.onStatusChange(() => {
        if (!done(this.mcp.manager.resolved(MCP_SERVER)?.tools ?? [])) return;
        stop();
        resolve();
      });
    });
    change(this.mcp.server);
    await changed;
  }

  async dropMcpConnections(): Promise<void> {
    const statuses: string[] = [];
    const stop = this.mcp.manager.onStatusChange((entry) => {
      if (entry.name === MCP_SERVER) statuses.push(entry.status);
    });
    try {
      await this.mcp.server.disconnect();
      await vi.waitFor(
        () => {
          const dropped = statuses.findIndex((status) => status !== 'connected');
          if (dropped === -1 || !statuses.slice(dropped).includes('connected')) {
            throw new Error(`the engine did not connect to MCP server ${MCP_SERVER} again after it dropped its connections; statuses: ${statuses.join(', ')}`);
          }
        },
        { timeout: MCP_RECONNECT_TIMEOUT_MS },
      );
    } finally {
      stop();
    }
  }

  async finishBackgroundTask(): Promise<void> {
    const notices = this.taskNotices();
    this.declarePendingBreaks();
    this.ledger.act();
    this.processes.finishOldest();
    try {
      await vi.waitFor(
        () => {
          if (this.taskNotices() === notices) throw new Error('no task notice yet');
        },
        { timeout: TASK_NOTICE_TIMEOUT_MS },
      );
    } catch {
      this.log.push(`  the engine had not put the notice of the finished background task into the history ${String(TASK_NOTICE_TIMEOUT_MS)} ms after it finished`);
    }
  }

  async finishBackgroundTaskWhileHeld(hold: Hold, release = true): Promise<boolean> {
    if (this.processes.count === 0) {
      if (release) hold.release();
      return false;
    }
    const terminated = this.agent.onceAny(['task.terminated']);
    this.ledger.act();
    this.processes.finishOldest();
    await terminated;
    if (release) hold.release();
    return true;
  }

  async untilHeld(hold: Hold): Promise<boolean> {
    while (!hold.isReached) {
      if (this.handleNextEntry()) continue;
      if (!this.loop().snapshot().hasPendingRequests) return false;
      await this.wake(hold.reached());
    }
    return true;
  }

  canRejectCompaction(): boolean {
    return this.planCut().summaryPrefix.length > 1;
  }

  async compact(rejected = false): Promise<boolean> {
    const cut = this.planCut();
    const prefix = cut.summaryPrefix;
    // The engine also weighs in the usage the provider measured, so it can find room
    // for a retry where this plain estimate finds none.
    const keepThinking = shouldKeepUnsignedThinking(this.loop());
    const retriable = rejected && shrinkCompactionHistoryAfterOverflow(prefix, (message) => estimateMessageTokens(message, { keepThinking })).length > 0;
    const sent = this.model.requests().length;
    if (rejected && prefix.length > 0) this.model.lane('compaction').script(httpError(400, { message: CONTEXT_TOO_LONG }));
    if (!rejected && prefix.length > 0) this.declarePendingBreaks({ prefix, preserveLatestStep: cut.preserveLatestStep });
    const finished = this.agent.onceAny(['compaction.completed', 'compaction.cancelled', 'compaction.blocked', 'error']);
    this.ledger.act();
    const historyLength = this.loop().messages().length;
    await this.agent.rpc.beginCompaction({});
    const outcome = await finished;
    if (prefix.length === 0 && outcome !== 'compaction.cancelled') throw new Error(`manual compaction without anything to summarize ended with ${outcome}`);
    if (outcome === 'compaction.cancelled' && (prefix.length === 0 || rejected)) {
      if (retriable) throw new Error('the engine gave up on a rejected manual compaction although a shorter one was left to send');
      if (this.loop().messages().length !== historyLength) throw new Error('cancelled compaction changed the history');
      await this.settle();
      return false;
    }
    if (outcome !== 'compaction.completed') throw new Error(`manual compaction ended with ${outcome}`);
    if (rejected) this.allowRetryBreaks(sent);
    await this.settle();
    return true;
  }

  async settle(): Promise<void> {
    for (let round = 1; ; round += 1) {
      if (round > SETTLE_ROUNDS) throw new Error(`the engine loop still reported a running turn after it settled ${String(SETTLE_ROUNDS)} times`);
      let idle = false;
      const settled = this.loop().settled().then(() => {
        idle = true;
      });
      while (!idle) {
        if (!this.handleNextEntry()) await this.wake(settled);
      }
      while (this.handleNextEntry());
      const snapshot = this.loop().snapshot();
      if (!snapshot.hasPendingRequests) break;
      if (snapshot.state === 'idle') {
        this.log.push(`  the engine settled and keeps work for the next prompt: ${String(snapshot.notificationCount)} notice(s), ${String(snapshot.queue.length)} queued prompt(s)`);
        break;
      }
    }
    await this.untilStopHooksRan();
    this.answers.length = 0;
    for (const [turn, lane] of this.lanes) {
      if (lane.pending === 0) continue;
      this.log.push(`  turn ${String(turn)} ended with ${String(lane.pending)} scripted reply step(s) unused`);
      lane.clear();
    }
  }

  check(step: string, prompts: readonly string[], found: readonly string[] = []): number {
    this.steps.push(step);
    const problems = [...this.model.problems(), ...this.messageProblems(), ...this.unexplainedBreaks(), ...this.breakpointProblems(), ...found, ...this.lifecycleProblems()];
    this.ledger.act();
    const compactions = this.model.requests('compaction').filter((request) => !this.rejected(request.index)).length;
    const compacted = compactions > this.compactionsChecked;
    this.compactionsChecked = compactions;
    const undoable = this.agent.get(IAgentConversationUndoService).availability().maxTurns;
    if (compacted ? undoable > prompts.length : undoable !== prompts.length) {
      problems.push(`the engine can undo ${String(undoable)} turn(s), but ${String(prompts.length)} prompt(s) were sent since the last compaction`);
    }
    problems.push(...this.deliveryProblems(compacted ? prompts.slice(prompts.length - Math.min(undoable, prompts.length)) : prompts));
    if (problems.length > 0) throw new SequenceFailure(step, problems);
    return undoable;
  }

  async restart(): Promise<void> {
    while (this.handleNextEntry());
    const sent = this.model.requests().length;
    let reopened: TestAgentContext | undefined;
    this.reopenProblems.push(...this.ledger.reopen(() => reopened?.snapshots.entries ?? []));
    this.processes.orphanRunning();
    const hooks = this.hooks ? { hookEngine: sequenceHooks(this.ledger, this.ledger.epoch) } : {};
    const resumed = await this.agent.resumeFromWire({ ...hooks, beforeRestore: (agent) => (reopened = agent) });
    const live = this.agent;
    this.agent = resumed;
    this.observeAutomaticCompaction();
    this.cursor = 0;
    if (this.settledToolsUndone && this.excludes(UNDO_DROPS_SETTLED_TOOLS)) this.expectSettledToolsLost(live.get(IAgentLoopService).baselineTools());
    await this.closeComparingResume(live, 'restart');
    await this.settle();
    const made = this.model.requests().slice(sent);
    if (made.length > 0) {
      this.reopenProblems.push(`reopening the session made ${String(made.length)} model request(s) by itself (#${made.map((request) => String(request.index)).join(', #')}); restored work must wait for the next prompt`);
    }
  }

  async fork(at: number | undefined, runningPrompt?: string): Promise<ForkOutcome> {
    while (this.handleNextEntry());
    const turns = forkableTurns(await this.agent.persistedWireRecords());
    const turn = at === undefined || turns.length === 0 ? undefined : turns[at % turns.length]!;
    const step = turn === undefined ? 'fork the session' : `fork at turn ${String(turn.id)} of the wire`;
    const model = createFakeModel({ checkMessages: false, roleOf: compactionRoleOf });
    model.lane('compaction').unscripted({ reply: say('Summary of the conversation so far.') });
    let opened: TestAgentContext | undefined;
    const ledger = new TurnLedger({ hooks: this.hooks, running: () => 0 }, () => opened?.snapshots.entries ?? []);
    try {
      let fork: TestAgentContext;
      try {
        fork = await this.agent.forkFromWire({
          model,
          ...(turn === undefined ? {} : { turnIndex: turn.id }),
          ...(this.hooks ? { hookEngine: sequenceHooks(ledger, ledger.epoch) } : {}),
          beforeRestore: (agent) => (opened = agent),
        });
      } catch (error) {
        return { step, problems: [`${step} failed: ${firstLine(error)}; a session forks at any turn it has finished`] };
      }
      const problems = await this.forkProblems(fork, model, ledger, turn?.later ?? [], runningPrompt === undefined ? [] : [runningPrompt]);
      try {
        await ledger.whileMuted(() => this.closeComparingResume(fork, `${step}, then close the fork`));
      } catch (error) {
        if (!(error instanceof SequenceFailure)) throw error;
        problems.push(...error.problems);
      }
      if (problems.length === 0) {
        try {
          model.verify();
        } catch (error) {
          problems.push(`the fork's model: ${firstLine(error)}`);
        }
      }
      return { step, problems };
    } finally {
      await model.close();
    }
  }

  private async forkProblems(fork: TestAgentContext, model: FakeModel, ledger: TurnLedger, later: readonly string[], keeps: readonly string[]): Promise<string[]> {
    const loop = fork.get(IAgentLoopService);
    await loop.settled();
    const made = model.requests();
    if (made.length > 0) return [`opening the fork made ${String(made.length)} model request(s) by itself (#${made.map((request) => String(request.index)).join(', #')}); restored work must wait for the next prompt`];
    const problems: string[] = [];
    const history = loop.messages().filter((message) => message.role !== 'assistant').map((message) => message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''));
    for (const text of later) {
      if (history.some((message) => message.includes(text))) problems.push(`the fork carries ${JSON.stringify(text)}, which the source sent after the turn it forked at`);
    }
    for (const text of keeps) {
      const kept = history.filter((message) => withoutReminders(message).includes(text)).length;
      if (kept !== 1) problems.push(`the fork carries ${JSON.stringify(text)} ${String(kept)} times; a fork of a running session keeps the running turn's prompt once`);
    }
    const text = `Fork ${String(this.forkTexts.length + 1)}: check the shapes.`;
    this.forkTexts.push(text);
    const planning = (await fork.rpc.getPlan({})) !== null;
    model.script(say('The fork is done.'));
    ledger.act();
    await fork.rpc.prompt({ input: [{ type: 'text', text }] });
    await loop.settled();
    await this.untilStopHooksRan(ledger);
    problems.push(...planModeProblems(model.requests('main')[0], planning));
    const last = model.requests().findLast((request) => request.lane !== 'compaction');
    const carried = last?.view.messages.filter((message) => message.role !== 'assistant' && withoutReminders(message.text).includes(text)).length ?? 0;
    if (carried !== 1) problems.push(`${last === undefined ? 'the fork sent no request, so it' : `request #${String(last.index)}, the last one the fork sent,`} carries ${JSON.stringify(text)} ${String(carried)} times; the prompt sent to a fork reaches its model exactly once`);
    return [...problems, ...model.problems(), ...ledger.problems(true).map((problem) => `in the fork: ${problem}`)];
  }

  private deliveryProblems(prompts: readonly string[]): string[] {
    const latest = this.model.promptCache().findLast((entry) => entry.role === 'main' && !entry.rejected);
    if (latest === undefined) return [];
    const request = this.model.request(latest.request);
    const problems: string[] = [];
    for (const text of this.forkTexts) {
      if (request.view.messages.some((message) => message.text.includes(text))) problems.push(`request #${String(request.index)}, the last one the main agent sent, carries ${JSON.stringify(text)}, which was only sent to a fork; a fork and its source go their own ways`);
    }
    for (const text of prompts) {
      const sent = this.sentAt.get(text);
      if (sent === undefined || latest.request < sent) continue;
      const carried = request.view.messages.filter((message) => message.role !== 'assistant' && withoutReminders(message.text).includes(text)).length;
      if (carried !== 1) problems.push(`request #${String(request.index)}, the last one the main agent sent, carries ${JSON.stringify(text)} ${String(carried)} times; each prompt reaches the model exactly once until it is undone or compacted`);
    }
    return problems;
  }

  private lifecycleProblems(): string[] {
    const problems = [...this.reopenProblems, ...this.ledger.problems(true)];
    this.reopenProblems.length = 0;
    return problems;
  }

  private async untilStopHooksRan(ledger = this.ledger): Promise<void> {
    if (ledger.pendingStops() === 0) return;
    try {
      await vi.waitFor(
        () => {
          if (ledger.pendingStops() > 0) throw new Error('a Stop hook has not run yet');
        },
        { timeout: STOP_HOOK_TIMEOUT_MS },
      );
    } catch {
      this.log.push(`  ${String(ledger.pendingStops())} Stop hook(s) had not run ${String(STOP_HOOK_TIMEOUT_MS)} ms after the engine settled`);
    }
  }

  async finish(): Promise<void> {
    while (this.handleNextEntry());
    if (this.pendingBreaks.some((pending) => pending.reason === UNDO_BREAK && pending.since === this.model.requests().length)) await this.promptAfterUndo();
    await this.ledger.whileMuted(() => this.closeComparingResume(this.agent, 'closing the session'));
    const problems = [...this.messageProblems(), ...this.breakpointProblems(), ...this.lifecycleProblems()];
    if (problems.length > 0) throw new SequenceFailure('closing the session', problems);
    this.model.verify();
  }

  private async promptAfterUndo(): Promise<void> {
    const turn = Math.max(0, ...this.lanes.keys()) + 1;
    const step = 'prompt after the last undo: answer';
    await this.prompt({ turn, text: turnText(turn, 'Check the shapes.'), steps: [say(`Turn ${String(turn)} is done.`)], answers: [] });
    await this.settle();
    this.steps.push(step);
    const problems = [...this.model.problems(), ...this.messageProblems(), ...this.unexplainedBreaks(), ...this.breakpointProblems()];
    if (problems.length > 0) throw new SequenceFailure(step, problems);
  }

  async dispose(): Promise<void> {
    await this.agent.dispose();
    await this.model.close();
    await this.mcp.manager.shutdown();
    await this.mcp.server.close();
    await Promise.all([...this.planFiles].map((file) => rm(file, { force: true })));
  }

  // Only the engine knows whether a rejected compaction is retried, so the break
  // of the retry is judged after it was sent.
  private allowRetryBreaks(sent: number): void {
    const retry = this.model.promptCache().find((entry) => entry.request >= sent && entry.role === 'compaction' && !entry.rejected);
    if (retry === undefined) throw new Error('the compaction completed although the provider rejected its only request');
    this.declarePendingBreaks(undefined, {
      before: sent,
      declare: (reason, { at }) => {
        if (retry.break?.part === at) this.model.allowCacheBreak(retry.request, reason);
      },
    });
  }

  private declarePendingBreaks(
    compaction?: { readonly prefix: readonly Message[]; readonly preserveLatestStep: boolean },
    retry?: { readonly before: number; readonly declare: (reason: string, options: { readonly at: CacheBreakPart }) => void },
  ): void {
    const dropsOldest = retry !== undefined;
    const before = retry?.before ?? this.model.requests().length;
    const declare = retry?.declare ?? ((reason: string, options: CacheBreakOptions): void => this.model.expectCacheBreak(reason, options));
    const model = this.loop().getModel();
    const baseline = this.lastMainRequest(model);
    const thinking = this.loop().bindingSnapshot().thinkingLevel;
    this.thinkingLevels.push({ request: before, level: thinking });
    const thinkingBreak = baseline === undefined ? undefined : this.thinkingBreakFrom(baseline.index, thinking, dropsOldest);
    const due: { readonly pending: PendingBreak; readonly position: number }[] = [];
    this.pendingBreaks = this.pendingBreaks.filter((pending) => {
      if (pending.part === 'history' && this.compactedSince(pending.since, before)) {
        this.log.push(`  no break declared because ${pending.reason}${pending.kept === undefined ? '' : `, kept before ${JSON.stringify(pending.kept)}`}; the history was compacted since`);
        return false;
      }
      if (pending.sentTo.has(model) && !pending.declaredFor.has(model)) {
        const { kept } = pending;
        const position = kept === undefined ? -1 : (baseline?.view.messages.findLastIndex((message) => message.callId === kept || message.text.includes(kept)) ?? -1);
        due.push({ pending, position });
      }
      return [...pending.sentTo].some((sent) => !pending.declaredFor.has(sent) && sent !== model);
    });
    for (const { pending } of due) pending.declaredFor.add(model);
    const firstDue = due.find(({ pending }) => pending.part === 'header') ?? due.toSorted((left, right) => left.position - right.position)[0];
    const earliest = firstDue?.pending;
    const cutoff = compaction !== undefined && !dropsOldest && baseline !== undefined
      ? this.compactionCutoff(baseline, compaction.prefix, compaction.preserveLatestStep)
      : undefined;
    if (thinkingBreak !== undefined) {
      declare(`the thinking level is part of the request parameters, and ${model} last got ${thinkingBreak}`, { at: 'header' });
    } else if (cutoff !== undefined && (firstDue === undefined || (firstDue.pending.part === 'history' && cutoff.position < firstDue.position))) {
      declare(COMPACTION_TAIL_BREAK, {
        at: 'history',
        ...(cutoff.kept === undefined ? {} : { keepsBefore: cutoff.kept }),
      });
    } else if (earliest !== undefined && (earliest.part === 'header' || !dropsOldest)) {
      declare(earliest.reason, { at: earliest.part, ...(earliest.kept === undefined ? {} : { keepsBefore: earliest.kept }) });
    } else if (dropsOldest && baseline !== undefined) {
      if (this.compactedSince(baseline.index, before)) {
        this.log.push(`  no break declared because the provider rejected the compaction; the history was compacted since request #${String(baseline.index)}, the last one ${model} got, so the history restarts anyway`);
      } else {
        declare('the provider rejected the compaction as too long, and the retry leaves out the oldest messages', { at: 'history' });
      }
    }
  }

  /** A retried compaction is only allowed the break; the next reply still has it ahead. */
  private thinkingBreakFrom(baseline: number, thinking: string, retried: boolean): string | undefined {
    const sent = this.thinkingLevels.findLast((recorded) => recorded.request <= baseline)?.level;
    if (sent === undefined || sent === thinking) return undefined;
    const declared = this.declaredThinkingBreaks.get(baseline) ?? new Set<string>();
    if (declared.has(thinking)) return undefined;
    if (!retried) this.declaredThinkingBreaks.set(baseline, declared.add(thinking));
    return sent;
  }

  private planCut(): CompactionCut {
    const loop = this.loop();
    const toolSelect = this.agent.get(IAgentToolSelectService);
    const tokenCounting = this.agent.get(ISessionTokenCountingService);
    const strategy = new RuntimeCompactionStrategy(() => {
      const resolved = loop.resolveModelContext();
      const model = resolved.model;
      const configured = model.maxInputSize ?? model.maxContextSize ?? 0;
      const modelAlias = loop.data().modelAlias;
      const observed =
        modelAlias === undefined
          ? undefined
          : this.agent.get(IAgentStateService).get(fullCompactionObservedMaxContextTokensByModelKey).get(modelAlias);
      const effectiveMax =
        observed === undefined ? configured : configured <= 0 ? observed : Math.min(configured, observed);
      return { ...resolved, model: { ...model, maxContextSize: effectiveMax, maxInputSize: effectiveMax } };
    });
    const history = projectCompactionBoundaryMessages([...loop.previewRequestContent().messages]);
    const requester = loop.loop.baseRequester;
    const contents = requester === undefined ? undefined : contentsOf(requester);
    const requiresSignedToolThinking =
      contents?.protocol?.name === 'anthropic' &&
      !protocolKeepsUnsignedThinking('anthropic', contents.model?.spec?.name ?? '');
    const dangling = loop.loop.state.danglingToolCallIds;
    const stepIndex = findLatestCommittedAssistantIndex(loop.rawHistory());
    const step = dangling.size === 0 ? undefined : loop.rawHistory()[stepIndex];
    const hasDanglingToolCalls =
      dangling.size > 0 &&
      step?.role === 'assistant' &&
      step.toolCalls.some((call) => dangling.has(call.id));
    const requestOverhead = tokenCounting.requestSize({
      systemPrompt: loop.getSystemPrompt(),
      tools: toolSelect.defaultTools().filter((tool) => tool.deferred !== true),
      messages: [],
    });
    const preview = loop.previewRequestContent();
    const previewOverhead = tokenCounting.requestSize({
      systemPrompt: preview.systemPrompt,
      tools: preview.tools.filter((tool) => tool.deferred !== true),
      messages: [],
    });
    return planCompactionCut(history, {
      postCompactionBudget: strategy.postCompactionMessageBudget(Math.max(requestOverhead, previewOverhead)),
      keepThinking: shouldKeepUnsignedThinking(loop),
      requiresSignedToolThinking,
      hasUnloadedDynamicToolCall:
        toolSelect.enabled() && toolSelect.hasUnloadedDynamicToolCall(history, findLatestCommittedAssistantIndex(history)),
      hasDanglingToolCalls,
    } satisfies Required<NonNullable<Parameters<typeof planCompactionCut>[1]>>);
  }

  private observeAutomaticCompaction(): void {
    this.agent.get(IAgentFullCompactionService).onWillCompact((task) => {
      if (task.trigger !== 'auto') return;
      const baseline = this.lastMainRequest(this.loop().getModel());
      if (baseline === undefined) return;
      const cut = this.planCut();
      const kept = this.compactionCutoff(baseline, cut.summaryPrefix, cut.preserveLatestStep)?.kept;
      const capture = capturedTools(this.loop().previewRequestContent().messages, baseline.lane, cut);
      const first = this.model.requests().length;
      void task.promise.then(() => {
        const entry = this.model.promptCache().find((request) => request.request >= first && request.role === 'compaction' && !request.rejected);
        if (entry && capture) this.compactedTools.set(entry.request, capture);
        if (kept !== undefined && entry?.baseline === baseline.index && entry.break?.part === 'history' && entry.explanation === undefined &&
          this.model.promptDifference(baseline.index, entry.request, { keepsBefore: kept }) === undefined) {
          this.model.allowCacheBreak(entry.request, COMPACTION_TAIL_BREAK);
        }
      }, () => undefined);
    });
  }

  private compactionCutoff(baseline: ModelRequest, prefix: readonly Message[], preserveLatestStep = false): { readonly position: number; readonly kept?: PromptBoundary } | undefined {
    const last = prefix.at(-1);
    if (last === undefined) return undefined;
    const messages = baseline.view.messages;
    const assistants = messages.filter((message) => message.role === 'assistant');
    const replies = prefix.filter((message) => message.role === 'assistant');
    const anchor = replies.at(-1);
    const sent = anchor === undefined ? undefined : assistants[replies.length - 1];
    if (anchor === undefined || sent === undefined) return undefined;
    const ids = new Set(anchor.toolCalls.map((call) => call.rawId ?? call.id));
    if (anchor.toolCalls.length === 0) {
      const text = anchor.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
      if (text === '' || sent.text !== text || sent.calls.length !== 0) return undefined;
    } else if (sent.calls.length !== ids.size || !sent.calls.every((call) => ids.has(call.id))) {
      return undefined;
    }
    let position: number;
    if (preserveLatestStep) {
      const nextAssistant = assistants[replies.length];
      if (nextAssistant === undefined) return undefined;
      position = messages.indexOf(nextAssistant);
    } else {
      position = messages.indexOf(sent) + 1;
      const anchorPos = prefix.lastIndexOf(anchor);
      if (anchor.toolCalls.length > 0 && prefix[anchorPos + 1]?.role === 'tool') {
        while (ids.size > 0) {
          const result = messages[position++];
          if (result?.role !== 'tool' || result.callId === undefined || !ids.delete(result.callId)) return undefined;
        }
        if (baseline.protocol === 'openai' && isToolImageMessage(messages[position], prefix.slice(anchorPos + 1))) {
          position += 1;
        }
      }
      const trailingUsers = prefix.slice(anchorPos + 1).filter((message) => message.role !== 'tool');
      for (const user of trailingUsers) {
        const text = user.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
        if (text === '') continue;
        while (position < messages.length && messages[position]?.role === 'user' && !messages[position]!.text.includes(text)) {
          position += 1;
        }
        if (messages[position]?.role !== 'user' || !messages[position]!.text.includes(text)) return undefined;
        position += 1;
      }
    }
    const omitted = messages[position];
    if (omitted === undefined) return undefined;
    if (omitted.role === 'tool' && omitted.callId && anchor.toolCalls.some(call => (call.rawId ?? call.id) === omitted.callId)) {
      return { position, kept: { toolResultFor: omitted.callId } };
    }
    for (const part of omitted.parts) {
      if (part.type === 'text' && part.text !== '' && !messages.some((message, offset) => offset !== position && message.text.includes(part.text))) {
        return { position, kept: part.text };
      }
    }
    return { position };
  }

  private lastMainRequest(model: string): ModelRequest | undefined {
    const entry = this.model.promptCache().findLast((cached) => cached.role === 'main' && cached.model === model && !cached.rejected);
    return entry === undefined ? undefined : this.model.request(entry.request);
  }

  private taskNotices(): number {
    return this.loop()
      .messages()
      .filter((message) => message.attributes?.origin?.kind === 'task').length;
  }

  compactedSince(request: number, before?: number): boolean {
    return this.model.requests().slice(request, before).some((sent) => sent.lane === 'compaction' && !this.rejected(sent.index));
  }

  private loop(): IAgentLoopService {
    return this.agent.get(IAgentLoopService);
  }

  private expectSettledToolsLost(liveTools: readonly ToolDescription[]): void {
    const resumedTools = this.loop().baselineTools();
    const announces = this.agent.get(IAgentToolSelectService).enabled();
    const listed = (tools: readonly ToolDescription[]): string => JSON.stringify(tools.filter((tool) => !announces || tool.deferred !== true));
    const announced = (tools: readonly ToolDescription[]): string => tools.flatMap((tool) => (announces && tool.deferred === true ? [tool.name] : [])).toSorted().join('\n');
    const sameListed = listed(resumedTools) === listed(liveTools);
    if (sameListed && announced(resumedTools) === announced(liveTools)) return;
    const part: CacheBreakPart = sameListed ? 'history' : 'header';
    const sentTo = new Set(this.model.promptCache().flatMap((entry) => (entry.role === 'main' && !entry.rejected && entry.model !== undefined ? [entry.model] : [])));
    this.pendingBreaks.push({ reason: SETTLED_TOOLS_LOST_BREAK, part, since: this.model.requests().length, sentTo, declaredFor: new Set() });
    this.log.push(`  the agent resumed from the wire has another ${part === 'header' ? 'tool list' : 'list of tools to announce'} than the live agent; ${UNDO_DROPS_SETTLED_TOOLS.issue}: an undo dropped the tool list its turn settled`);
  }

  private async closeComparingResume(agent: Conversation['agent'], step: string): Promise<void> {
    const running = this.processes.count;
    try {
      await agent.close();
    } catch (error) {
      const found = (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';
      if (!found.startsWith(RESUMED_AGENT_BREAKS)) throw error;
      if (this.settledToolsUndone && this.excludes(UNDO_DROPS_SETTLED_TOOLS) && /keeps: tools\[|tools_added/.test(found)) {
        this.log.push(`  ${found.slice(0, 300)}; not reported because of ${UNDO_DROPS_SETTLED_TOOLS.issue}: an undo dropped the tool list its turn settled`);
        return;
      }
      if (running > 0 && found.endsWith(RESUMED_AGENT_COMPACTED)) {
        this.log.push(`  ${found.slice(0, 300)}; not reported: ${String(running)} background task(s) still ran, so the resumed agent got a notice that each was lost, and the notices took it past the compaction threshold`);
        return;
      }
      throw new SequenceFailure(step, [found]);
    }
  }

  private handleNextEntry(): boolean {
    const entry = this.agent.snapshots.entries[this.cursor];
    if (entry === undefined) return false;
    this.cursor += 1;
    if (entry.type === '[wire]') this.trackSettledTools(entry.event, (entry.args as { readonly origin?: { readonly kind: string } }).origin?.kind);
    if (entry.type === '[wire]' && entry.event === 'turn.ended') this.endedTurns.add((entry.args as { readonly turnId: number }).turnId);
    if (entry.type === '[rpc]' && entry.event === 'requestApproval') this.answerApproval(entry);
    if (entry.type === '[rpc]' && entry.event === 'requestQuestion') this.agent.snapshots.respond(entry, questionAnswer(entry.args as QuestionRequest));
    return true;
  }

  private trackSettledTools(record: string, origin?: string): void {
    // An undo takes the turn that a finished background task started together with the prompt before it.
    if ((record === 'turn.prompt' || record === 'turn.steer') && origin !== 'task') this.turnsSettlingTools.push(false);
    if (record !== 'tools.settled') return;
    this.settledToolsUndone = false;
    if (this.turnsSettlingTools.length > 0) this.turnsSettlingTools[this.turnsSettlingTools.length - 1] = true;
  }

  private answerApproval(entry: RecordedEventEntry): void {
    const { turnId } = entry.args as { readonly turnId: number };
    if (this.endedTurns.has(turnId)) {
      this.log.push(`  turn ${String(turnId)} asked for an approval after it ended; no answer of a later prompt is spent on it`);
      return;
    }
    const answer = this.answers.shift() ?? 'approve';
    if (answer === 'stop') {
      this.stopAnswers += 1;
      this.ledger.cancel();
      void this.agent.rpc.cancel({});
      return;
    }
    this.agent.snapshots.respond(entry, approvalResponse(answer));
  }

  private messageProblems(): string[] {
    const requests = this.model.requests();
    const problems: string[] = [];
    for (const request of requests.slice(this.requestsChecked)) {
      for (const problem of messageProblems(request.view.messages)) {
        if (!this.leftBehindByUndo(request, problem)) problems.push(`request #${String(request.index)} (${request.lane}): ${problem}`);
      }
      if (request.lane === 'compaction' && !this.rejected(request.index)) {
        const retained = new Set(this.loop().messages().flatMap((message) =>
          message.attributes?.origin?.kind === 'injection'
            ? message.content.flatMap((part) => part.type === 'text' ? remindersIn(part.text) : [])
            : [],
        ));
        for (const reminder of this.keptReminders) {
          if (!retained.has(reminder)) this.keptReminders.delete(reminder);
        }
        this.reportedLeftovers.clear();
      }
    }
    this.requestsChecked = requests.length;
    return problems;
  }

  private rejected(request: number): boolean {
    return this.model.promptCache().some((entry) => entry.request === request && entry.rejected);
  }

  private breakpointProblems(): readonly string[] {
    const entries = this.model.promptCache().filter((entry) => entry.request >= this.breakpointsChecked);
    this.breakpointsChecked = this.model.requests().length;
    const { problems, notes } = breakpointFindings(this.model, entries);
    this.log.push(...notes.map((note) => `  ${note}`));
    return problems;
  }

  private leftBehindByUndo(request: ModelRequest, problem: string): boolean {
    const at = DUPLICATE_MESSAGE.exec(problem)?.[1];
    if (at === undefined) return false;
    const text = request.view.messages[Number(at)]?.text ?? '';
    const reminders = remindersIn(text);
    if (withoutReminders(text) !== '' || reminders.length === 0 || !reminders.every((reminder) => this.keptReminders.has(reminder))) return false;
    if (!this.reportedLeftovers.has(Number(at))) {
      this.reportedLeftovers.set(Number(at), text);
      this.log.push(`  request #${String(request.index)}: messages[${at}] repeats a reminder that undo left behind; not reported because of ${UNDO_KEEPS_TURN_REMINDERS.issue} ${UNDO_KEEPS_TURN_REMINDERS.title}`);
    }
    return true;
  }

  private unexplainedBreaks(): string[] {
    return this.model
      .promptCache()
      .filter((entry) => entry.break !== undefined && entry.explanation === undefined && !entry.rejected)
      .map((entry) => `request #${String(entry.request)} (${entry.lane}) breaks the prompt cache of request #${String(entry.baseline)}: ${entry.break?.detail ?? ''}`);
  }

  private wake(signal: Promise<unknown>): Promise<void> {
    return new Promise((resolve) => {
      const wakeUp = (): void => {
        this.agent.emitter.off('event', wakeUp);
        resolve();
      };
      this.agent.emitter.on('event', wakeUp);
      if (this.cursor < this.agent.snapshots.entries.length) wakeUp();
      signal.then(wakeUp, wakeUp);
    });
  }
}

export function questionArgs(dismissed: boolean): { readonly questions: readonly unknown[] } {
  const options = [
    { label: 'Text', description: 'Check the text shapes.' },
    { label: 'Parts', description: 'Check the shapes with parts.' },
  ];
  return { questions: [{ question: dismissed ? DISMISSED_QUESTION : ANSWERED_QUESTION, header: 'Shape', options }] };
}

function questionAnswer(request: QuestionRequest): QuestionResult {
  const [first] = request.questions;
  if (first === undefined || first.question === DISMISSED_QUESTION) return null;
  return { answers: { [first.options[0]?.label ?? 'Text']: true } };
}

function approvalResponse(answer: Exclude<ApprovalAnswer, 'stop'>): { decision: 'approved' | 'rejected'; scope?: 'session'; feedback?: string } {
  switch (answer) {
    case 'approve':
      return { decision: 'approved' };
    case 'approve for the session':
      return { decision: 'approved', scope: 'session' };
    case 'reject':
      return { decision: 'rejected' };
    case 'reject with feedback':
      return { decision: 'rejected', feedback: 'Use another shape instead.' };
  }
}

function smallWindowSize(provider: SequenceProvider): number {
  return provider === 'openai_responses' ? 32_768 : 16_000;
}

function describeConfig(config: SequenceConfig): string {
  const window = config.smallWindow ? `a ${String(smallWindowSize(config.provider))}-token context window` : 'the default context window';
  const on = (enabled: boolean): string => (enabled ? 'on' : 'off');
  return `start on ${config.provider} with image input ${on(config.images)}, thinking ${on(config.thinking)}, on-demand tool loading ${on(config.toolLoading)}, hooks ${on(config.hooks)} and ${window}`;
}
