import type { ComputedRef, InjectionKey } from 'vue';
import type { ChatTurn, ToolCall } from '../../core/client/types';
import { normalizeToolName } from '../../core/lib';
import { argFilePath, parseArgRecord, str } from './tool-calls/toolArgs';

const LINE_TOOLS = new Set([
  'sendmessage',
  'forwardmessage',
  'threadcreate',
  'threadstop',
  'threadcompact',
  'threadmove',
  'mergethreads',
  'resolvethreadinteraction',
  'rolewrite',
  'roledelete',
  'wrapup',
  'addtooutcome',
  'pinfiles',
]);

const FAILS_IN_ITS_OWN_LINE: ReadonlySet<string> = new Set(['threadcompact', 'mergethreads']);

const hidesFailure = (tool: ToolCall): boolean => tool.status === 'error' && !FAILS_IN_ITS_OWN_LINE.has(projectToolKind(tool));

export interface ProjectLineScope {
  readonly outputsDir?: string;
}

export function projectToolKind(tool: ToolCall): string {
  return normalizeToolName(tool.name);
}

const slashed = (path: string): string => path.replaceAll('\\', '/').replace(/\/+$/, '');

export function projectOutputName(tool: ToolCall, scope: ProjectLineScope | undefined): string | undefined {
  if (!scope?.outputsDir || projectToolKind(tool) !== 'write') return undefined;
  const path = argFilePath(parseArgRecord(tool.arg));
  const root = `${slashed(scope.outputsDir)}/`;
  if (path === undefined || !slashed(path).startsWith(root)) return undefined;
  const name = slashed(path).slice(root.length);
  return name === '' || name.split('/').includes('..') ? undefined : name;
}

export function isProjectLineCall(tool: ToolCall): boolean {
  return !hidesFailure(tool) && LINE_TOOLS.has(projectToolKind(tool));
}

export function isProjectLineTool(tool: ToolCall, scope: ProjectLineScope | undefined): boolean {
  if (scope === undefined || hidesFailure(tool)) return false;
  return isProjectLineCall(tool) || projectOutputName(tool, scope) !== undefined;
}

export function projectToolResult(tool: ToolCall): Record<string, unknown> {
  const raw = (tool.resultText ?? tool.output?.join('\n') ?? '').trim();
  if (!raw.startsWith('{')) return {};
  for (const text of [raw, raw.slice(0, raw.lastIndexOf('}') + 1), raw.split('\n', 1)[0]!]) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      continue;
    }
  }
  return {};
}

export function toolThread(tool: ToolCall): { id?: string; title?: string } {
  const args = parseArgRecord(tool.arg) ?? {};
  const result = projectToolResult(tool);
  const thread = (typeof result.thread === 'object' && result.thread !== null ? result.thread : result) as Record<string, unknown>;
  return {
    id: str(args.thread_id) ?? str(thread.thread_id) ?? str(thread.id),
    title: str(thread.title) ?? str(thread.thread_title) ?? str(args.title),
  };
}

export interface WrapUpQuestion {
  toolId: string;
  ask: string;
  options: readonly string[];
  items?: readonly string[];
  recommended?: string;
}

export function wrapUpQuestion(tool: ToolCall): WrapUpQuestion | undefined {
  if (tool.status !== 'ok' || projectToolKind(tool) !== 'wrapup') return undefined;
  const { ask, options, recommended } = projectToolResult(tool);
  const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
  if (!isText(ask) || !Array.isArray(options) || options.length < 2 || !options.every(isText)) return undefined;
  const question = { toolId: tool.id, ask, options, ...(typeof recommended === 'string' && options.includes(recommended) ? { recommended } : {}) };
  const items = projectToolResult(tool).items ?? parseArgRecord(tool.arg)?.items;
  if (!Array.isArray(items) || items.length === 0 || !items.every(isText)) return question;
  return { ...question, items: [...new Set(items.map((item) => item.trim()))] };
}

export function choiceText(option: string, items: readonly string[]): string {
  return items.length === 0 ? option : `${option}: ${items.join(', ')}`;
}

const MAX_ANSWER_CHARS = 8000;

export function isTooLongToSend(option: string, items: readonly string[]): boolean {
  return choiceText(option, items).length > MAX_ANSWER_CHARS;
}

export function canChoose(question: WrapUpQuestion, option: string, items: readonly string[]): boolean {
  if (isTooLongToSend(option, items)) return false;
  if (!question.options.includes(option)) return false;
  if (question.items === undefined) return items.length === 0;
  return items.length > 0 && items.every((item) => question.items!.includes(item));
}

export function openWrapUpQuestion(turns: readonly ChatTurn[]): WrapUpQuestion | undefined {
  let leftOutIn: number | undefined;
  for (const turn of turns.toReversed()) {
    if (turn.role === 'user') return undefined;
    if (turn.role !== 'assistant' || (leftOutIn !== undefined && turn.daemonTurnId === leftOutIn)) continue;
    const tools = turn.tools ?? turn.blocks?.flatMap((block) => (block.kind === 'tool' ? [block.tool] : [])) ?? [];
    const wrapUp = tools.findLast((tool) => tool.status === 'ok' && projectToolKind(tool) === 'wrapup');
    if (wrapUp === undefined) continue;
    const question = wrapUpQuestion(wrapUp);
    if (question !== undefined) return question;
    leftOutIn = turn.daemonTurnId;
  }
  return undefined;
}

export type WrapUpKeyFocus = 'nothing' | 'empty-message-box' | 'message-box' | 'elsewhere';

type WrapUpKey = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat' | 'defaultPrevented'>;

export function takesRecommended(event: WrapUpKey, focus: WrapUpKeyFocus, apple: boolean): boolean {
  if (event.key !== 'Enter' || event.repeat || event.altKey || event.shiftKey || event.defaultPrevented) return false;
  if (apple ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return false;
  return focus === 'nothing' || focus === 'empty-message-box';
}

export interface WrapUpChoices {
  openId: ComputedRef<string | undefined>;
  disabled: ComputedRef<boolean>;
  choose: (question: WrapUpQuestion, option: string, items: readonly string[]) => void;
  keyFocus: (event: KeyboardEvent) => WrapUpKeyFocus;
}

export const WrapUpChoicesKey: InjectionKey<WrapUpChoices> = Symbol('wrapUpChoices');

export interface SentMessage {
  id: string;
  to: string[];
  body: string;
  note?: string;
}

function recipients(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string' && item !== '');
  return typeof value === 'string' && value !== '' ? [value] : [];
}

const COMPLETE_TO = /[{,]\s*"to"\s*:\s*(?:"(?:[^"\\]|\\.)*"|\[\s*"(?:[^"\\]|\\.)*"(?:\s*,\s*"(?:[^"\\]|\\.)*")*\s*\])/;

export function sentRecipients(tool: ToolCall): string[] | undefined {
  const args = parseArgRecord(tool.arg);
  if (args !== null && COMPLETE_TO.test(tool.arg)) {
    const to = recipients(args.to);
    if (to.length > 0) return to;
  }
  const fromResult = recipients(projectToolResult(tool).to);
  return fromResult.length > 0 ? fromResult : undefined;
}

export function sentMessage(tool: ToolCall): SentMessage {
  const args = parseArgRecord(tool.arg) ?? {};
  const result = projectToolResult(tool);
  const to = recipients(args.to);
  return {
    id: str(result.message_id) ?? tool.id,
    to: to.length > 0 ? to : recipients(result.to),
    body: str(args.content) ?? str(args.message) ?? str(args.summary) ?? '',
    note: str(args.note) ?? str(result.note),
  };
}

export function toolMessageId(tool: ToolCall): string | undefined {
  const kind = projectToolKind(tool);
  return kind === 'sendmessage' || kind === 'forwardmessage' ? str(projectToolResult(tool).message_id) : undefined;
}
