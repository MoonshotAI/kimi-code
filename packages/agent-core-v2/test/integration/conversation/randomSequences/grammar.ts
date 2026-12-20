import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import * as fc from 'fast-check';
import { createTestHome } from '@moonshot-ai/testkit/fixtures';
import { batch, call, disconnect, held, read, say, streamError, think, thinkSigned, write, type Hold, type ModelRequest, type ReplyStep, type ScriptedStep } from '@moonshot-ai/testkit/model';

import { toolResultProblems } from './compactedTools';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentTaskService } from '#/features/task/agent/task';
import PLAN_FULL from '../../../../src/features/plan/injection/plan-mode-full-reminder.md?raw';
import PLAN_REENTRY from '../../../../src/features/plan/injection/plan-mode-reentry-reminder.md?raw';
import { IAgentPlanService } from '#/features/plan/plan';
import type { PermissionMode } from '#/agent/permissionPolicy/types';

import { STEER_MISSES_RETRIED_TOOL_CALLS } from './knownBugs';
import {
  BACKGROUND_COMMAND,
  BASIC_SHAPES,
  BLOCKED_SHAPE,
  DENIED_TOOL,
  EXIT_PLAN_TOOL,
  GUARDED_TOOL,
  LARGE_SHAPES,
  MAIN_MODEL,
  MCP_SEARCH,
  mcpTool,
  mcpToolName,
  OTHER_MODEL,
  QUESTION_TOOL,
  planModeProblems,
  questionArgs,
  REWRITTEN_SHAPE,
  SHAPE_TOOL,
  THINKING_LEVEL,
  TIMED_TOOL,
  TODO_TOOL,
  turnText,
  WRITE_TOOL,
  type ApprovalAnswer,
  type Conversation,
  type SequenceConfig,
  type SequenceProvider,
  type SequenceSetup,
} from './runner';

export interface SequenceState {
  readonly config: SequenceConfig;
  nextTurn: number;
  readonly turnPrompts: string[];
  permission: PermissionMode;
  planFile: string | undefined;
  plansEntered: number;
  shellCommands: number;
  swarm: boolean;
  thinking: ThinkingLevel;
  model: string;
  readonly mcpTools: string[];
  mcpChanges: number;
  backgroundTasks: number;
  lastTurn: FinishedTurn | undefined;
}

export type ThinkingLevel = 'off' | typeof THINKING_LEVEL;

export type TurnKind = 'prompt' | 'image' | 'skill';

export interface FinishedTurn {
  readonly turn: number;
  readonly text: string;
  readonly kind: TurnKind;
  readonly requests: readonly number[];
}

export interface ReplyPlan {
  readonly toolSteps: readonly (readonly string[])[];
  readonly thinking: boolean;
  readonly answers: readonly ApprovalAnswer[];
  readonly retry?: RetryPlan;
}

export type RetryCause = 'stream error' | 'disconnect';

export interface RetryPlan {
  readonly step: number;
  readonly cause: RetryCause;
}

export type SequenceOps = 'pr' | 'nightly';

export type Interruption = 'steer' | 'queue' | 'stop' | 'fork' | 'background task' | 'queue behind a notice';

export interface HoldPlan {
  readonly interruption: Interruption;
  readonly step: number;
  readonly partial: boolean;
}

type SequenceCommand = fc.AsyncCommand<SequenceState, Conversation>;

interface HeldTurn {
  readonly turn: number;
  readonly text: string;
  readonly hold: Hold;
  readonly retriesToolCalls: boolean;
}

const CRASHING_SHAPE = 'crash';
const DENIED_CALL = 'denied';
const TIMED_PREFIX = 'timed:';
const MCP_CALL = 'mcp';
const NEWEST_MCP_CALL = 'mcp:newest';
const QUESTION_CALL = 'question';
const DISMISSED_QUESTION_CALL = 'question:dismissed';
const TODO_CALL = 'todo';
const EXIT_PLAN_CALL = 'exit plan mode';
const GUARD_BLOCKED_CALL = 'guarded:blocked';
const GUARD_REWRITTEN_CALL = 'guarded:rewritten';
const BACKGROUND_CALL = 'background';
const BASH_TOOL = 'Bash';
const PLAN_TEXT = '# Plan\n\n1. Check the shapes.\n2. Summarize them.\n';
export const SELECT_CALL = 'select';
const SIGNING_PROVIDERS: ReadonlySet<SequenceProvider> = new Set<SequenceProvider>(['anthropic', 'openai_responses', 'google-genai']);

export type McpChange = 'add' | 'update' | 'remove';

export function sequenceSetup(maxCommands: number, providers: readonly [SequenceProvider, ...SequenceProvider[]], ops: SequenceOps = 'pr'): SequenceSetup<SequenceState> {
  return { config: sequenceConfig(providers), commands: (config) => sequenceCommands(config, ops), state: initialState, maxCommands };
}

export function sequenceConfig(providers: readonly [SequenceProvider, ...SequenceProvider[]]): fc.Arbitrary<SequenceConfig> {
  return fc.record({ provider: fc.constantFrom(...providers), images: fc.boolean(), thinking: fc.boolean(), smallWindow: fc.boolean(), toolLoading: fc.boolean(), hooks: fc.boolean() });
}

export function initialState(config: SequenceConfig): SequenceState {
  return {
    config,
    nextTurn: 1,
    turnPrompts: [],
    permission: 'manual',
    planFile: undefined,
    plansEntered: 0,
    shellCommands: 0,
    swarm: false,
    thinking: config.thinking ? THINKING_LEVEL : 'off',
    model: MAIN_MODEL,
    mcpTools: [MCP_SEARCH],
    mcpChanges: 0,
    backgroundTasks: 0,
    lastTurn: undefined,
  };
}

export function replyPlan(config: SequenceConfig, ops: SequenceOps = 'pr'): fc.Arbitrary<ReplyPlan> {
  const basic = fc.constantFrom(...Object.keys(BASIC_SHAPES));
  const shape = fc.oneof(
    { arbitrary: basic, weight: 6 },
    { arbitrary: basic.map((name) => `${TIMED_PREFIX}${name}`), weight: 2 },
    { arbitrary: fc.constantFrom(...Object.keys(LARGE_SHAPES)), weight: 1 },
    { arbitrary: fc.constant(CRASHING_SHAPE), weight: 1 },
    { arbitrary: fc.constant(DENIED_CALL), weight: 1 },
    { arbitrary: fc.constantFrom(MCP_CALL, NEWEST_MCP_CALL), weight: 1 },
    { arbitrary: fc.constantFrom(QUESTION_CALL, DISMISSED_QUESTION_CALL), weight: 1 },
    { arbitrary: fc.constant(TODO_CALL), weight: 1 },
    { arbitrary: fc.constant(EXIT_PLAN_CALL), weight: 1 },
    ...(config.toolLoading ? [{ arbitrary: fc.constant(SELECT_CALL), weight: 1 }] : []),
    ...(config.hooks ? [{ arbitrary: fc.constantFrom(GUARD_BLOCKED_CALL, GUARD_REWRITTEN_CALL), weight: 1 }] : []),
    ...(ops === 'nightly' ? [{ arbitrary: fc.constant(BACKGROUND_CALL), weight: 1 }] : []),
  );
  const answer = fc.oneof(
    { arbitrary: fc.constantFrom<ApprovalAnswer>('approve', 'approve for the session', 'reject', 'reject with feedback'), weight: 9 },
    { arbitrary: fc.constant<ApprovalAnswer>('stop'), weight: 1 },
  );
  const plan = fc.record({
    toolSteps: fc.array(fc.array(shape, { minLength: 1, maxLength: 4 }), { maxLength: 3 }),
    thinking: fc.boolean(),
    answers: fc.array(answer, { maxLength: 6 }),
  });
  if (ops === 'pr') return plan;
  const retry = fc.record({ step: fc.nat({ max: 3 }), cause: fc.constantFrom<RetryCause>('stream error', 'disconnect') });
  return fc.oneof(
    { arbitrary: plan, weight: 4 },
    { arbitrary: fc.tuple(plan, retry).map(([base, failure]): ReplyPlan => ({ ...base, retry: failure })), weight: 1 },
  );
}

export function holdPlan(ops: SequenceOps = 'pr'): fc.Arbitrary<HoldPlan> {
  const interruptions: Interruption[] = ops === 'pr' ? ['steer', 'queue', 'stop', 'fork'] : ['steer', 'queue', 'stop', 'fork', 'background task', 'queue behind a notice'];
  return fc.record({
    interruption: fc.constantFrom(...interruptions),
    step: fc.nat({ max: 3 }),
    partial: fc.boolean(),
  });
}

export function sequenceCommands(config: SequenceConfig, ops: SequenceOps = 'pr'): fc.Arbitrary<SequenceCommand>[] {
  const prompt = config.images ? fc.constantFrom<TurnKind>('prompt', 'prompt', 'image') : fc.constant<TurnKind>('prompt');
  const reply = replyPlan(config, ops);
  const nightly: fc.WeightedArbitrary<SequenceCommand>[] = ops === 'nightly' ? [
    { arbitrary: fc.constant<SequenceCommand>(new BackgroundTaskCommand()), weight: 2 },
    { arbitrary: fc.tuple(fc.constantFrom<ToolResultCase>('read after write', 'invalid arguments'), fc.nat({ max: 999 })).map(([kind, value]) => new ToolResultCommand(kind, value)), weight: 1 },
  ] : [];
  const optional: fc.WeightedArbitrary<SequenceCommand>[] = config.thinking
    ? [{ arbitrary: reply.map((plan): SequenceCommand => new ThinkingCommand(plan)), weight: 1 }]
    : [];
  return [
    fc.oneof(
      { arbitrary: fc.tuple(reply, prompt).map(([plan, kind]): SequenceCommand => new PromptCommand(plan, kind)), weight: 5 },
      { arbitrary: reply.map((plan): SequenceCommand => new PromptCommand(plan, 'skill')), weight: 1 },
      { arbitrary: planEvents(), weight: 1 },
      { arbitrary: fc.constant<SequenceCommand>(new ShellCommand()), weight: 1 },
      { arbitrary: fc.constant<SequenceCommand>(new SwarmCommand()), weight: 1 },
      ...optional,
      { arbitrary: fc.constant<SequenceCommand>(new ModelCommand()), weight: 1 },
      { arbitrary: fc.constant<SequenceCommand>(new DateChangeCommand()), weight: 1 },
      { arbitrary: mcpEvents(), weight: 1 },
      { arbitrary: fc.tuple(reply, holdPlan(ops)).map(([plan, hold]): SequenceCommand => new InterruptedPromptCommand(plan, hold)), weight: 4 },
      { arbitrary: fc.constant<SequenceCommand>(new RestartCommand()), weight: 2 },
      { arbitrary: fc.tuple(fc.boolean(), fc.nat({ max: 15 })).map(([whole, pick]): SequenceCommand => new ForkCommand(whole, pick)), weight: 2 },
      { arbitrary: fc.constant<SequenceCommand>(new UndoCommand()), weight: 2 },
      { arbitrary: fc.constant<SequenceCommand>(new UndoResubmitCommand()), weight: 3 },
      { arbitrary: fc.boolean().map((rejected): SequenceCommand => new CompactCommand(rejected)), weight: 1 },
      { arbitrary: fc.constantFrom<PermissionMode>('manual', 'yolo', 'auto').map((mode): SequenceCommand => new PermissionCommand(mode)), weight: 1 },
      ...nightly,
    ),
  ];
}

function planEvents(): fc.Arbitrary<SequenceCommand> {
  return fc.oneof(
    { arbitrary: fc.constant<SequenceCommand>(new PlanModeCommand()), weight: 3 },
    { arbitrary: fc.constant<SequenceCommand>(new ClearPlanCommand()), weight: 1 },
  );
}

function mcpEvents(): fc.Arbitrary<SequenceCommand> {
  return fc.oneof(
    { arbitrary: fc.constantFrom<McpChange>('add', 'add', 'update', 'remove').map((change): SequenceCommand => new McpToolsCommand(change)), weight: 4 },
    { arbitrary: fc.constant<SequenceCommand>(new McpDisconnectCommand()), weight: 1 },
  );
}

async function runTurn(state: SequenceState, conversation: Conversation, plan: ReplyPlan, kind: TurnKind, step: string): Promise<void> {
  return runScriptedTurn(state, conversation, stepsOf(state.nextTurn, plan, state), plan.answers, kind, step);
}

async function runScriptedTurn(
  state: SequenceState,
  conversation: Conversation,
  steps: readonly ScriptedStep[],
  answers: readonly ApprovalAnswer[],
  kind: TurnKind,
  step: string,
  checkResults?: (requests: readonly ModelRequest[]) => string[],
): Promise<void> {
  const turn = state.nextTurn;
  state.nextTurn += 1;
  const text = turnText(turn, 'Check the shapes.');
  const since = conversation.model.requests().length;
  const stops = conversation.stops;
  const planning = state.planFile !== undefined;
  const script = { turn, text, steps, answers };
  if (kind === 'skill') await conversation.activateSkill(script);
  else await conversation.prompt(script, kind === 'image');
  state.turnPrompts.push(text);
  await conversation.settle();
  await syncPlan(state, conversation);
  const observed = conversation.turnRequests(turn, since);
  const requests = observed.map((request) => request.index);
  const finished = requests.length > 0 && conversation.stops === stops ? { turn, text, kind, requests } : undefined;
  const problems = planModeProblems(observed[0], planning);
  if (checkResults) problems.push(...checkResults(conversation.model.requests().slice(since)));
  checkStep(state, conversation, step, problems, finished);
}

export function stepsOf(turn: number, plan: ReplyPlan, state: Readonly<SequenceState>): ScriptedStep[] {
  let callIndex = 0;
  const steps: ReplyStep[] = plan.toolSteps.flatMap((shapes) => {
    const calls = shapes.map((shape) => {
      callIndex += 1;
      return callOf(shape, `call_t${String(turn)}_${String(callIndex)}`, turn, state);
    });
    const step = calls.length === 1 ? calls[0]! : batch(...calls);
    const planFile = state.planFile;
    if (!shapes.includes(EXIT_PLAN_CALL) || planFile === undefined || planFile === '') return [step];
    callIndex += 1;
    return [call(WRITE_TOOL, { path: planFile, content: PLAN_TEXT }, { id: `call_t${String(turn)}_${String(callIndex)}` }), step];
  }).map((step) => (plan.thinking && state.config.provider === 'google-genai' ? withFirstCallSigned(step) : step));
  const answer = say([`Turn ${String(turn)} is `, 'done.']);
  const thought = `Turn ${String(turn)} needs a short answer.`;
  if (!plan.thinking) steps.push(answer);
  else steps.push(SIGNING_PROVIDERS.has(state.config.provider) ? thinkSigned(thought, `signature-t${String(turn)}`, answer) : think(thought, answer));
  if (plan.retry !== undefined) {
    const at = Math.min(plan.retry.step, steps.length - 1);
    const step = steps[at]!;
    steps.splice(at, 0, plan.retry.cause === 'stream error' ? streamError(step) : disconnect(step));
  }
  return steps;
}

function withFirstCallSigned(step: ReplyStep): ReplyStep {
  const first = step.parts.findIndex((part) => part.type === 'call');
  return {
    ...step,
    parts: step.parts.map((part, index) =>
      index === first && part.type === 'call' ? { ...part, call: { ...part.call, extras: { ...part.call.extras, thought_signature_b64: `signature-${part.call.id ?? String(index)}` } } } : part,
    ),
  };
}

function retriedToolCallStep(plan: ReplyPlan, steps: readonly ScriptedStep[]): number | undefined {
  if (plan.retry === undefined) return undefined;
  const retried = Math.min(plan.retry.step, steps.length - 2) + 1;
  return retried < steps.length - 1 ? retried : undefined;
}

function callIdsOf(step: ScriptedStep): string[] {
  if (step.kind !== 'reply') return [];
  return step.parts.flatMap((part) => (part.type === 'call' && part.call.id !== undefined ? [part.call.id] : []));
}

function steerMissedRetry(conversation: Conversation, held: number, calls: readonly string[]): string[] {
  if (calls.length === 0 || conversation.excludes(STEER_MISSES_RETRIED_TOOL_CALLS)) return [];
  const ran = conversation.model
    .requests()
    .some((request) => request.index > held && request.view.messages.some((message) => message.callId !== undefined && calls.includes(message.callId)));
  return ran ? [`the steer did not interrupt request #${String(held)}, the retry of a reply that streamed tool calls, so the calls ${calls.join(', ')} of the retry ran`] : [];
}

function callOf(shape: string, id: string, turn: number, state: Readonly<SequenceState>): ReplyStep {
  if (shape === DENIED_CALL) return call(DENIED_TOOL, { shape: 'text' }, { id });
  if (shape === MCP_CALL) return call(mcpToolName(MCP_SEARCH), { query: 'shapes' }, { id, invalid: state.config.toolLoading || !state.mcpTools.includes(MCP_SEARCH) });
  if (shape === NEWEST_MCP_CALL) {
    const tool = state.mcpTools.at(-1) ?? MCP_SEARCH;
    return call(mcpToolName(tool), tool === MCP_SEARCH ? { query: 'shapes' } : { page: 'shapes' }, { id, invalid: true });
  }
  if (shape === QUESTION_CALL || shape === DISMISSED_QUESTION_CALL) return call(QUESTION_TOOL, questionArgs(shape === DISMISSED_QUESTION_CALL), { id });
  if (shape === TODO_CALL) return call(TODO_TOOL, { todos: todosOf(turn) }, { id });
  if (shape === EXIT_PLAN_CALL) return call(EXIT_PLAN_TOOL, {}, { id });
  if (shape === GUARD_BLOCKED_CALL || shape === GUARD_REWRITTEN_CALL) return call(GUARDED_TOOL, { shape: shape === GUARD_BLOCKED_CALL ? BLOCKED_SHAPE : REWRITTEN_SHAPE }, { id });
  if (shape === SELECT_CALL) return call('select_tools', { names: (state.mcpTools.length === 0 ? [MCP_SEARCH] : state.mcpTools).map(mcpToolName) }, { id });
  if (shape === BACKGROUND_CALL) return call(BASH_TOOL, { command: `${BACKGROUND_COMMAND} ${String(turn)}`, description: 'Count the shapes', run_in_background: true }, { id });
  if (shape.startsWith(TIMED_PREFIX)) return call(TIMED_TOOL, { shape: shape.slice(TIMED_PREFIX.length) }, { id });
  return call(SHAPE_TOOL, { shape }, { id });
}

async function syncPlan(state: SequenceState, conversation: Conversation): Promise<void> {
  const plan = await conversation.agent.rpc.getPlan({});
  state.planFile = plan === null ? undefined : (plan.path ?? '');
  if (state.planFile !== undefined && state.planFile !== '') conversation.planFiles.add(state.planFile);
}

async function syncUndoneModes(state: SequenceState, conversation: Conversation): Promise<void> {
  const loop = conversation.agent.get(IAgentLoopService);
  state.model = loop.getModel();
  state.thinking = loop.bindingSnapshot().thinkingLevel === 'off' ? 'off' : THINKING_LEVEL;
  await syncPlan(state, conversation);
}

function todosOf(turn: number): { readonly title: string; readonly status: 'pending' | 'in_progress' | 'done' }[] {
  const finished = turn % 2 === 0;
  return [
    { title: `Check the shapes of turn ${String(turn)}`, status: finished ? 'done' : 'in_progress' },
    { title: 'Summarize the shapes', status: finished ? 'done' : 'pending' },
  ];
}

function checkStep(state: SequenceState, conversation: Conversation, step: string, problems: readonly string[] = [], finished?: FinishedTurn): void {
  state.lastTurn = finished;
  state.backgroundTasks = conversation.processes.count;
  const undoable = conversation.check(step, state.turnPrompts, problems);
  state.turnPrompts.splice(0, state.turnPrompts.length - undoable);
}

function describePlan(plan: ReplyPlan): string {
  const parts = plan.toolSteps.map((shapes) => (shapes.length === 1 ? `call ${shapes[0]!}` : `${String(shapes.length)} calls in parallel (${shapes.join(', ')})`));
  parts.push(plan.thinking ? 'think and answer' : 'answer');
  const answers = plan.answers.length === 0 ? '' : `; approvals: ${plan.answers.join(', ')}`;
  const retry = plan.retry === undefined ? '' : `; reply step ${String(plan.retry.step + 1)} first ends with a ${plan.retry.cause}`;
  return `${parts.join(', then ')}${answers}${retry}`;
}

export class PromptCommand implements SequenceCommand {
  constructor(
    readonly plan: ReplyPlan,
    readonly kind: TurnKind = 'prompt',
  ) {}

  check(): boolean {
    return true;
  }

  run(state: SequenceState, conversation: Conversation): Promise<void> {
    return runTurn(state, conversation, this.plan, this.kind, this.toString());
  }

  toString(): string {
    const how = { prompt: 'prompt', image: 'prompt with an image', skill: `activate the skill` }[this.kind];
    return `${how}: ${describePlan(this.plan)}`;
  }
}

type ToolResultCase = 'read after write' | 'invalid arguments';

export class ToolResultCommand implements SequenceCommand {
  constructor(readonly kind: ToolResultCase, readonly value: number) {}

  check(state: Readonly<SequenceState>): boolean {
    return state.planFile === undefined && state.permission !== 'auto';
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    const turn = state.nextTurn;
    const callId = `result_${String(turn)}`;
    const observe = (reply: ReplyStep, expected: string) => {
      const step = state.config.provider === 'google-genai' && state.config.thinking ? withFirstCallSigned(reply) : reply;
      const steps = [step, say(`Turn ${String(turn)} is done.`)];
      return runScriptedTurn(state, conversation, steps, [], 'prompt', this.toString(), (requests) =>
        toolResultProblems(requests, conversation.compactedTools, turn, callId, expected));
    };
    if (this.kind === 'invalid arguments') {
      await observe(call(SHAPE_TOOL, { shape: this.value }, { id: callId, invalid: true }), 'Invalid args for tool');
      return;
    }
    const home = await createTestHome('tool-sequence');
    try {
      const path = join(home.workspace, 'sample.txt');
      const content = `sample ${String(turn)}.${String(this.value)}`;
      await observe(batch(write({ path, content }), read(path, { id: callId })), content);
    } finally {
      await home.remove();
    }
  }

  toString(): string {
    return `tool result: ${this.kind} (${String(this.value)})`;
  }
}

export class ThinkingCommand implements SequenceCommand {
  constructor(readonly plan: ReplyPlan) {}

  check(): boolean {
    return true;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    state.thinking = state.thinking === 'off' ? THINKING_LEVEL : 'off';
    await conversation.agent.rpc.setThinking({ level: state.thinking });
    await runTurn(state, conversation, this.plan, 'prompt', this.toString(state.thinking));
  }

  toString(level?: ThinkingLevel): string {
    return `set thinking to ${level ?? 'the other level'}, then prompt: ${describePlan(this.plan)}`;
  }
}

export class ClearPlanCommand implements SequenceCommand {
  check(state: Readonly<SequenceState>): boolean {
    return state.planFile !== undefined && state.planFile !== '';
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    await conversation.agent.rpc.clearPlan({});
    const plan = await conversation.agent.rpc.getPlan({});
    const problems = plan === null ? ['the plan was gone when it was cleared'] : plan.content.trim() === '' ? [] : ['clearing the plan left content in the plan file'];
    checkStep(state, conversation, this.toString(), problems);
  }

  toString(): string {
    return 'clear the plan';
  }
}

export class ShellCommand implements SequenceCommand {
  check(): boolean {
    return true;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    state.shellCommands += 1;
    const command = `ls shapes-${String(state.shellCommands)}`;
    conversation.ledger.act();
    const result = await conversation.agent.rpc.runShellCommand({ command });
    const problems = result.isError === true ? [`the shell command ${command} failed: ${result.stderr}`] : [];
    checkStep(state, conversation, this.toString(command), problems);
  }

  toString(command?: string): string {
    return command === undefined ? 'run a shell command' : `run the shell command ${command}`;
  }
}

export class PlanModeCommand implements SequenceCommand {
  check(): boolean {
    return true;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    const entering = state.planFile === undefined;
    if (entering) {
      state.plansEntered += 1;
      await conversation.agent.get(IAgentPlanService).enter(`shapes-plan-${String(state.plansEntered)}-${randomBytes(4).toString('hex')}`);
    } else {
      await conversation.agent.rpc.cancelPlan({});
    }
    await syncPlan(state, conversation);
    checkStep(state, conversation, this.toString(entering));
  }

  toString(entered?: boolean): string {
    if (entered === undefined) return 'enter or leave plan mode';
    return entered ? 'enter plan mode' : 'leave plan mode';
  }
}

export class SwarmCommand implements SequenceCommand {
  check(): boolean {
    return true;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    state.swarm = !state.swarm;
    if (state.swarm) await conversation.agent.rpc.enterSwarm({ trigger: 'manual' });
    else await conversation.agent.rpc.exitSwarm({});
    const problems = (await conversation.agent.rpc.getSwarmMode({})) === state.swarm ? [] : [`swarm mode did not ${state.swarm ? 'start' : 'end'}`];
    checkStep(state, conversation, this.toString(state.swarm), problems);
  }

  toString(entered?: boolean): string {
    if (entered === undefined) return 'enter or leave swarm mode';
    return entered ? 'enter swarm mode' : 'leave swarm mode';
  }
}

export class InterruptedPromptCommand implements SequenceCommand {
  constructor(
    readonly plan: ReplyPlan,
    readonly hold: HoldPlan,
  ) {}

  check(): boolean {
    return true;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    const turn = state.nextTurn;
    state.nextTurn += 1;
    const since = conversation.model.requests().length;
    const planning = state.planFile !== undefined;
    const holdName = `turn ${String(turn)} streams`;
    const text = turnText(turn, 'Check the shapes.');
    const steps = stepsOf(turn, this.plan, state);
    const index = this.heldStep(steps);
    const retriedCalls = this.hold.interruption === 'steer' && index === retriedToolCallStep(this.plan, steps) ? callIdsOf(steps[index]!) : [];
    steps[index] = held(holdName, steps[index]!, this.hold.partial ? 1 : 0);
    await conversation.prompt({ turn, text, steps, answers: this.plan.answers });
    state.turnPrompts.push(text);
    const hold = conversation.model.hold(holdName);
    const request = (await conversation.untilHeld(hold)) ? await hold.reached() : undefined;
    const interrupted = request === undefined ? [] : await this.interrupt(state, conversation, { turn, text, hold, retriesToolCalls: retriedCalls.length > 0 });
    await conversation.settle();
    await syncPlan(state, conversation);
    const problems = planModeProblems(conversation.turnRequests(turn, since)[0], planning);
    if (request) problems.push(...interrupted, ...steerMissedRetry(conversation, request.index, retriedCalls));
    checkStep(state, conversation, request === undefined ? `${this.toString()} (the turn ended before it reached the hold)` : this.toString(), problems);
  }

  toString(): string {
    const interruption = { steer: 'steer', queue: 'queue another prompt', stop: 'stop', fork: 'fork the session', 'background task': 'let a background task finish', 'queue behind a notice': 'let a background task finish, then queue another prompt' }[this.hold.interruption];
    const where = `${this.hold.partial ? 'partway through' : 'at the start of'} reply step ${String(this.hold.step + 1)}`;
    return `prompt and ${interruption} ${where}: ${describePlan(this.plan)}`;
  }

  private heldStep(steps: readonly ScriptedStep[]): number {
    return Math.min(this.hold.step, steps.length - 1);
  }

  private async interrupt(state: SequenceState, conversation: Conversation, { turn, text, hold, retriesToolCalls }: HeldTurn): Promise<readonly string[]> {
    switch (this.hold.interruption) {
      case 'steer': {
        const steer = turnText(turn, 'Also look at the error shapes.');
        state.turnPrompts.push(steer);
        conversation.ledger.act();
        conversation.sending(steer);
        if (!retriesToolCalls) {
          await conversation.agent.rpc.steer({ input: [{ type: 'text', text: steer }] });
          return [];
        }
        const steered = conversation.agent.onceAny(['prompt.steered']);
        const sent = conversation.agent.rpc.steer({ input: [{ type: 'text', text: steer }] });
        await steered;
        hold.release();
        await conversation.settle();
        await sent;
        return [];
      }
      case 'queue':
      case 'queue behind a notice': {
        if (this.hold.interruption === 'queue behind a notice') await conversation.finishBackgroundTaskWhileHeld(hold, false);
        const queuedTurn = state.nextTurn;
        state.nextTurn += 1;
        const queued = turnText(queuedTurn, 'Then summarize.');
        await conversation.prompt({ turn: queuedTurn, text: queued, steps: [say(`Turn ${String(queuedTurn)} is done.`)], answers: [] });
        hold.release();
        state.turnPrompts.push(queued);
        return [];
      }
      case 'stop':
        conversation.ledger.cancel();
        await conversation.agent.rpc.cancel({});
        return [];
      case 'fork': {
        const { problems } = await conversation.fork(undefined, text);
        hold.release();
        return problems;
      }
      case 'background task':
        await conversation.finishBackgroundTaskWhileHeld(hold);
        return [];
    }
  }
}

export class BackgroundTaskCommand implements SequenceCommand {
  check(state: Readonly<SequenceState>): boolean {
    return state.backgroundTasks > 0;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    await conversation.finishBackgroundTask();
    await conversation.settle();
    await syncPlan(state, conversation);
    checkStep(state, conversation, this.toString());
  }

  toString(): string {
    return 'a background task finishes';
  }
}

export class RestartCommand implements SequenceCommand {
  check(state: Readonly<SequenceState>): boolean {
    return state.nextTurn > 1;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    await conversation.restart();
    checkStep(state, conversation, this.toString());
  }

  toString(): string {
    return 'restart';
  }
}

export class ForkCommand implements SequenceCommand {
  constructor(
    readonly whole: boolean,
    readonly pick: number,
  ) {}

  check(state: Readonly<SequenceState>): boolean {
    return state.nextTurn > 1;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    const { step, problems } = await conversation.fork(this.whole ? undefined : this.pick);
    checkStep(state, conversation, step, problems);
  }

  toString(): string {
    return this.whole ? 'fork the session' : `fork at finished turn ${String(this.pick)} (modulo the turns on the wire)`;
  }
}

export class UndoCommand implements SequenceCommand {
  check(state: Readonly<SequenceState>): boolean {
    return state.turnPrompts.length > 0;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    const undone = state.turnPrompts.pop()!;
    await conversation.undo(undone, true);
    await syncUndoneModes(state, conversation);
    checkStep(state, conversation, this.toString());
  }

  toString(): string {
    return 'undo';
  }
}

// A task launched during the withdrawn turn can still be running after compaction.
// Its new notice may extend the original request, never precede or replace any of it.
function addsRunningTasks(first: ModelRequest, again: ModelRequest, conversation: Conversation): boolean {
  const last = again.view.messages.at(-1);
  const notice = last?.parts.at(-1);
  if (last?.role !== 'user' || notice?.type !== 'text' ||
    !notice.text.startsWith('<system-reminder>\nBackground tasks are still running after context compaction:')) return false;
  const tasks = conversation.agent.get(IAgentTaskService).list(true).filter(task => task.detached);
  if (!tasks.length || !tasks.every(task => notice.text.includes(`- ${task.taskId} (${task.kind}): ${task.description}`))) return false;
  // Providers may put adjacent user messages in one message with multiple parts.
  const messages = again.view.messages.slice(0, -1);
  if (last.parts.length > 1) messages.push({ ...last, text: last.text.slice(0, -notice.text.length), parts: last.parts.slice(0, -1) });
  return JSON.stringify(first.view) === JSON.stringify({ ...again.view, messages });
}

// Undo restores plan mode but leaves the file written by the original turn on disk.
// A new reentry notice is valid only in place of that turn's full notice, with the rest identical.
async function planFileReentry(first: ModelRequest, again: ModelRequest, conversation: Conversation, prompt: string): Promise<boolean> {
  const plan = await conversation.agent.rpc.getPlan({});
  if (!plan?.path || plan.content !== PLAN_TEXT) return false;
  const original = PLAN_FULL + '\n\nPlan file: ' + plan.path;
  const reentry = PLAN_REENTRY + '\n\nPlan file: ' + plan.path;
  const last = first.view.messages.findLastIndex(message => message.role === 'user' && message.text.includes(original));
  const input = first.view.messages.findLastIndex(message => message.role === 'user' && message.text.includes(prompt));
  if (input < 0 || last < input) return false;
  const message = first.view.messages[last]!;
  const messages = first.view.messages.with(last, {
    ...message,
    text: message.text.replace(original, reentry),
    parts: message.parts.map(part => part.type === 'text' ? { ...part, text: part.text.replace(original, reentry) } : part),
  });
  return JSON.stringify({ ...first.view, messages }) === JSON.stringify(again.view);
}

export class UndoResubmitCommand implements SequenceCommand {
  check(state: Readonly<SequenceState>): boolean {
    return state.lastTurn !== undefined && state.turnPrompts.at(-1) === state.lastTurn.text;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    const undone = state.lastTurn!;
    const first = conversation.model.request(undone.requests[0]!);
    const grew = conversation.model.promptDifference(first.index, undone.requests.at(-1)!) !== undefined;
    state.turnPrompts.pop();
    await conversation.undo(undone.text, grew);
    await syncUndoneModes(state, conversation);
    const since = conversation.model.requests().length;
    const script = { turn: undone.turn, text: undone.text, steps: [say(`Turn ${String(undone.turn)} is done again.`)], answers: [] };
    if (undone.kind === 'skill') await conversation.activateSkill(script);
    else await conversation.prompt(script, undone.kind === 'image');
    state.turnPrompts.push(undone.text);
    await conversation.settle();
    await syncPlan(state, conversation);
    const [again] = conversation.turnRequests(undone.turn, since);
    const problems: string[] = [];
    if (again === undefined) {
      problems.push(`doing turn ${String(undone.turn)} again made no request`);
    } else if (conversation.compactedSince(since)) {
      conversation.log.push(`  request #${String(again.index)} does turn ${String(undone.turn)} again after the history was compacted, so it is not compared with request #${String(first.index)}`);
    } else {
      const difference = conversation.model.promptDifference(first.index, again.index);
      if (difference !== undefined) {
        const prefix = conversation.model.promptDifference(first.index, again.index, { keepsBefore: undone.text });
        const expected = prefix === undefined && (
          addsRunningTasks(first, again, conversation) || await planFileReentry(first, again, conversation, undone.text)
        );
        if (!expected) {
          problems.push(`request #${String(again.index)} does the undone turn again, but differs from that turn's first request #${String(first.index)}: ${difference}`);
        }
      }
    }
    checkStep(state, conversation, this.toString(), problems);
  }

  toString(): string {
    return 'undo the last turn and do it again';
  }
}

export class CompactCommand implements SequenceCommand {
  constructor(readonly rejected: boolean) {}

  check(state: Readonly<SequenceState>): boolean {
    return state.turnPrompts.length > 0;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    const rejected = this.rejected && conversation.canRejectCompaction();
    const compacted = await conversation.compact(rejected);
    if (compacted) state.turnPrompts.length = 0;
    checkStep(state, conversation, this.toString(rejected));
  }

  toString(rejected = this.rejected): string {
    return rejected ? 'compact; the provider rejects the first attempt as too long' : 'compact';
  }
}

export class ModelCommand implements SequenceCommand {
  check(): boolean {
    return true;
  }

  run(state: SequenceState, conversation: Conversation): Promise<void> {
    state.model = state.model === MAIN_MODEL ? OTHER_MODEL : MAIN_MODEL;
    const loop = conversation.agent.get(IAgentLoopService);
    loop.update({ modelAlias: state.model });
    const model = loop.getModel();
    const problems = model === state.model ? [] : [`switching to ${state.model} left the session on ${model}`];
    checkStep(state, conversation, this.toString(state.model), problems);
    return Promise.resolve();
  }

  toString(model?: string): string {
    return model === undefined ? 'switch to the other model' : `switch to ${model}`;
  }
}

export class DateChangeCommand implements SequenceCommand {
  check(): boolean {
    return true;
  }

  run(state: SequenceState, conversation: Conversation): Promise<void> {
    const date = conversation.clock.nextDay();
    checkStep(state, conversation, this.toString(date));
    return Promise.resolve();
  }

  toString(date?: string): string {
    return date === undefined ? 'the date changes' : `the date changes to ${date}`;
  }
}

export class McpToolsCommand implements SequenceCommand {
  constructor(readonly change: McpChange) {}

  check(state: Readonly<SequenceState>): boolean {
    return this.change === 'add' || state.mcpTools.length > 0;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    state.mcpChanges += 1;
    const step = await this.apply(state, conversation, state.mcpChanges);
    checkStep(state, conversation, step);
  }

  toString(): string {
    return `the MCP server ${{ add: 'adds a tool', update: 'changes a tool description', remove: 'removes a tool' }[this.change]}`;
  }

  private async apply(state: SequenceState, conversation: Conversation, change: number): Promise<string> {
    switch (this.change) {
      case 'add': {
        const name = `lookup${String(change)}`;
        await conversation.changeMcpTools(
          (server) => server.addTool(mcpTool(name, `Look up page ${String(change)} of the docs.`)),
          (tools) => tools.some((tool) => tool.name === name),
        );
        state.mcpTools.push(name);
        return `the MCP server adds ${name}`;
      }
      case 'update': {
        const name = state.mcpTools.at(-1)!;
        const description = `Search the docs, revision ${String(change)}.`;
        await conversation.changeMcpTools(
          (server) => server.updateTool(name, { description }),
          (tools) => tools.some((tool) => tool.name === name && tool.description === description),
        );
        return `the MCP server changes the description of ${name}`;
      }
      case 'remove': {
        const name = state.mcpTools.pop()!;
        await conversation.changeMcpTools(
          (server) => server.removeTool(name),
          (tools) => !tools.some((tool) => tool.name === name),
        );
        return `the MCP server removes ${name}`;
      }
    }
  }
}

export class McpDisconnectCommand implements SequenceCommand {
  check(): boolean {
    return true;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    await conversation.dropMcpConnections();
    checkStep(state, conversation, this.toString());
  }

  toString(): string {
    return 'the MCP server drops its connections and the engine connects again';
  }
}

export class PermissionCommand implements SequenceCommand {
  constructor(readonly mode: PermissionMode) {}

  check(state: Readonly<SequenceState>): boolean {
    return state.permission !== this.mode;
  }

  async run(state: SequenceState, conversation: Conversation): Promise<void> {
    state.permission = this.mode;
    await conversation.agent.rpc.setPermission({ mode: this.mode });
    checkStep(state, conversation, this.toString());
  }

  toString(): string {
    return `permission ${this.mode}`;
  }
}

const COMMAND_TYPES = {
  PromptCommand,
  ThinkingCommand,
  ToolResultCommand,
  ClearPlanCommand,
  ShellCommand,
  PlanModeCommand,
  SwarmCommand,
  InterruptedPromptCommand,
  RestartCommand,
  ForkCommand,
  UndoCommand,
  UndoResubmitCommand,
  CompactCommand,
  ModelCommand,
  DateChangeCommand,
  McpToolsCommand,
  McpDisconnectCommand,
  PermissionCommand,
  BackgroundTaskCommand,
};

export interface SavedCommand {
  readonly type: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export function saveCommand(command: unknown): SavedCommand {
  const type = (command as object).constructor.name;
  if (!Object.hasOwn(COMMAND_TYPES, type)) throw new Error(`${type} is not a command of the random sequences`);
  return { type, fields: { ...(command as object) } };
}

export function loadCommand(saved: SavedCommand): SequenceCommand {
  if (!Object.hasOwn(COMMAND_TYPES, saved.type)) throw new Error(`${saved.type} is not a command of the random sequences`);
  const type = COMMAND_TYPES[saved.type as keyof typeof COMMAND_TYPES];
  return Object.assign(Object.create(type.prototype) as SequenceCommand, saved.fields);
}
