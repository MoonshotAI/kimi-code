import type { AppProjectMessageReport, AppProjectThreadStatus } from '../../core/api';
import type { ChatTurn, ProjectMessageTurnData } from '../../core/client/types';
import { joinLines } from '../projects/titleSpacing';

export type ProjectMessagePeer =
  | { kind: 'unknown' }
  | { kind: 'coordinator' }
  | { kind: 'thread'; threadId: string; title: string }
  | { kind: 'threads'; count: number; threadIds: string[] };

export interface ProjectMessageView {
  id: string;
  direction: 'from' | 'to';
  peer: ProjectMessagePeer;
  body: string;
  preview?: string;
  state?: AppProjectThreadStatus;
  report?: AppProjectMessageReport;
  forwarded?: boolean;
  note?: string;
  withYourMessage?: boolean;
  queued?: boolean;
  queuedThreadIds?: string[];
  createdAt?: string;
}

const COORDINATOR_AGENT_ID = 'main';
const ENVELOPE_START = /^\[(?:Forwarded from User via Coordinator|(?:Message|Steer)\s+from)/i;
const SHORT_ENVELOPE = /^\[[^\]]*\]\s*/;
const PROMPT_SECTIONS = /^(?:<(thread_role|thread_constraints)>[\s\S]*?<\/\1>\s*)+/;
const TITLE_HEADING = /^# [^\n]*\n\s*\n/;
const INLINE_NOTE = /^\[Coordinator note:\s*([\s\S]*?)\]\s*/i;
const REPORT_HEADLINE = /^Thread ".*" \([^\s()]+\) finished its turn \(status: (\w+)\)\.[^\S\n]*(?:\n+|$)/;

export function isCoordinatorAgent(agentId: string | undefined): boolean {
  return agentId === undefined || agentId === '' || agentId === COORDINATOR_AGENT_ID || agentId === 'coordinator';
}

function envelopesOf(message: ProjectMessageTurnData | undefined): string[] {
  const label = message?.fromLabel;
  if (label === undefined) return [];
  if (message?.forwarded === true) {
    return [`[Forwarded from User via ${label}${message.note === undefined ? '' : ` — Note from Coordinator: ${message.note}`}]\n\n`];
  }
  const summary = message?.summary;
  return summary === undefined ? [] : ['Message', 'Steer'].map((kind) => `[${kind} from ${label} — ${summary}]\n\n`);
}

function withoutEnvelope(text: string, message: ProjectMessageTurnData | undefined): string {
  if (!ENVELOPE_START.test(text)) return text;
  const exact = envelopesOf(message).find((envelope) => text.startsWith(envelope));
  if (exact !== undefined) return text.slice(exact.length);
  const note = message?.note;
  const noteEnd = note ? text.indexOf(`${note}]\n\n`) : -1;
  const end = noteEnd < 0 ? text.indexOf('\n\n') : noteEnd + note!.length + 1;
  const head = end < 0 ? text : text.slice(0, end);
  return head.endsWith(']') ? text.slice(head.length).trimStart() : text.replace(SHORT_ENVELOPE, '');
}

export function projectMessageText(turn: ChatTurn): { body: string; note?: string } {
  let body = withoutEnvelope(turn.text, turn.projectMessage);
  const inline = INLINE_NOTE.exec(body);
  if (inline !== null) body = body.slice(inline[0].length);
  const note = turn.projectMessage?.note?.trim() || inline?.[1]?.trim();
  return { body: body.trim(), ...(note ? { note } : {}) };
}

export function threadBriefText(body: string): string {
  return body.replace(PROMPT_SECTIONS, '').replace(TITLE_HEADING, '').trim();
}

export function projectMessageReportOf(turn: ChatTurn): { report: AppProjectMessageReport; body: string } | undefined {
  const message = turn.projectMessage;
  if (message === undefined || message.forwarded === true || isCoordinatorAgent(message.fromAgentId)) return undefined;
  const full = message.report?.fullContent;
  const { body } = projectMessageText(full === undefined ? turn : { ...turn, text: full });
  const headline = REPORT_HEADLINE.exec(body);
  const rest = headline === null ? body : body.slice(headline[0].length).trim();
  if (message.report !== undefined) return { report: message.report, body: rest };
  if (headline === null) return undefined;
  const status = headline[1] === 'done' ? 'done' : headline[1] === 'waiting_on_you' ? 'waiting_on_you' : 'idle';
  return { report: { status, outcome: 'completed' }, body: rest };
}

export interface StopDetails {
  byUser: boolean;
  violation?: string;
  recap?: string;
}

const STOP_SENTENCE = /^It was stopped( by the user)?(?: at step \d+ of \d+)?(?=[:\n]|$)/;
const MAIN_FOLDER_CHANGES_LINE_OLD_OR_NEW = /^(?:This read-only thread changed files in the main folder|It changed files in the main folder, which it should have left alone): (.*)$/m;
const RECAP = /^Before that: ([\s\S]*)$/m;

export function stopDetailsOf(body: string, reason: string | undefined): StopDetails {
  const sentence = STOP_SENTENCE.exec(body);
  if (sentence === null) return { byUser: true, ...(body === '' ? {} : { recap: body }) };
  const rest = body.slice(sentence[0].length);
  const after = reason !== undefined && rest.startsWith(`: ${reason}`) ? rest.slice(reason.length + 2) : rest.replace(/^:[^\n]*/, '');
  const recap = RECAP.exec(after)?.[1]?.trim();
  const violation = MAIN_FOLDER_CHANGES_LINE_OLD_OR_NEW.exec(recap === undefined ? after : after.slice(0, after.indexOf('Before that: ')))?.[1];
  return {
    byUser: sentence[1] !== undefined,
    ...(violation === undefined ? {} : { violation }),
    ...(recap === undefined || recap === '' ? {} : { recap }),
  };
}

export function isFinishedReport(turn: ChatTurn | undefined): boolean {
  if (turn?.role !== 'project_message') return false;
  const outcome = projectMessageReportOf(turn)?.report.outcome;
  return outcome === 'completed' || outcome === 'blocked';
}

export function reportRef(threadId: string, fromEnd: number, turnNumber?: number): string {
  return `report:${threadId}:${fromEnd}${turnNumber === undefined ? '' : `:${turnNumber}`}`;
}

export interface ReportRef {
  threadId: string;
  fromEnd: number;
  turnNumber?: number;
}

export function parseReportRef(ref: string): ReportRef | undefined {
  const match = /^report:(.+?):(\d+)(?::(\d+))?$/.exec(ref);
  if (match === null) return undefined;
  return { threadId: match[1]!, fromEnd: Number(match[2]), ...(match[3] === undefined ? {} : { turnNumber: Number(match[3]) }) };
}

export const THREAD_BRIEF_REF = 'brief';

export function groupFoldId(messageId: string): string {
  return `group:${messageId}`;
}

const LINE_SOURCE = 1200;
const LINE_LENGTH = 400;

export function lineText(markdown: string): string {
  const code: string[] = [];
  const text = markdown.trim().slice(0, LINE_SOURCE)
    .replaceAll(/^\s*(?:`{3,}|~{3,}).*$/gm, '')
    .replaceAll(/`([^`\n]+)`/g, (_, inner: string) => {
      code.push(inner);
      return '\u0000';
    })
    .replaceAll(/!?\[([^\]]*)\]\((?:<[^>]*>|[^)])*\)/g, '$1')
    .replaceAll(/<\/?(?:a|b|br|details|em|i|img|p|strong|sub|summary|sup)\b[^>]*>/gi, ' ')
    .replaceAll(/^[\s|:]*-{3,}[\s|:-]*$/gm, '')
    .replaceAll(/^\s*\|.*$/gm, (row) => row.replaceAll('|', ' '))
    .replaceAll(/^\s*(?:>\s*)*(?:(?:#{1,6}|[-*+]|\d+\.)\s+)?(?:\[[ xX]\]\s+)?/gm, '\n')
    .replaceAll(/\*\*|__|~~/g, '')
    .replaceAll(/(?<![\w*])\*(\S(?:[^*\n]*\S)?)\*(?![\w*])/g, '$1')
    .replaceAll(/(?<!\w)_(\S(?:[^_\n]*\S)?)_(?!\w)/g, '$1')
    .replaceAll('`', '')
    .replaceAll('\u0000', () => code.shift() ?? '')
    .trim();
  return joinLines(text).slice(0, LINE_LENGTH);
}

export function previewText(markdown: string): string {
  const paragraph = markdown.trim().split(/\n\s*\n/, 1)[0] ?? '';
  const text = paragraph
    .replaceAll(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replaceAll(/`+/g, '')
    .replaceAll(/\*\*|__/g, '')
    .trim();
  return joinLines(text);
}
