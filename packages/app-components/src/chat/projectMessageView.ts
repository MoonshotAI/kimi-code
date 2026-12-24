import type { AppProjectMessageReport } from '@moonshot-ai/app-core/api';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';

export type ProjectMessagePeer =
  | { kind: 'coordinator' }
  | { kind: 'thread'; threadId: string; title: string }
  | { kind: 'threads'; count: number; threadIds: string[] };

export interface ProjectMessageView {
  id: string;
  direction: 'from' | 'to';
  peer: ProjectMessagePeer;
  body: string;
  report?: AppProjectMessageReport;
  forwarded?: boolean;
  note?: string;
  withYourMessage?: boolean;
  queued?: boolean;
  queuedThreadIds?: string[];
  createdAt?: string;
}

export interface ProjectReportItem {
  id: string;
  threadId: string;
  title: string;
  body: string;
}

const COORDINATOR_AGENT_ID = 'main';
const ENVELOPE = /^\[(?:Forwarded from User via Coordinator|(?:Message|Steer)\s+from)[^\]]*\]\s*/i;
const PROMPT_SECTIONS = /^(?:<(thread_role|thread_constraints)>[\s\S]*?<\/\1>\s*)+/;
const TITLE_HEADING = /^# [^\n]*\n\s*\n/;
const INLINE_NOTE = /^\[Coordinator note:\s*([\s\S]*?)\]\s*/i;
const REPORT_HEADLINE = /^Thread ".*" \([^\s()]+\) finished its turn \(status: (\w+)\)\.[^\S\n]*(?:\n+|$)/;

export function isCoordinatorAgent(agentId: string | undefined): boolean {
  return agentId === undefined || agentId === '' || agentId === COORDINATOR_AGENT_ID || agentId === 'coordinator';
}

export function projectMessageText(turn: ChatTurn): { body: string; note?: string } {
  let body = turn.text.replace(ENVELOPE, '');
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
  const { body } = projectMessageText(turn);
  const headline = REPORT_HEADLINE.exec(body);
  const rest = headline === null ? body : body.slice(headline[0].length).trim();
  if (message.report !== undefined) return { report: message.report, body: rest };
  if (headline === null) return undefined;
  const status = headline[1] === 'done' ? 'done' : headline[1] === 'waiting_on_you' ? 'waiting_on_you' : 'idle';
  return { report: { status, outcome: 'completed' }, body: rest };
}

export function isFinishedReport(turn: ChatTurn | undefined): boolean {
  if (turn?.role !== 'project_message') return false;
  const outcome = projectMessageReportOf(turn)?.report.outcome;
  return outcome === 'completed' || outcome === 'blocked';
}

export function reportRef(threadId: string, fromEnd: number): string {
  return `report:${threadId}:${fromEnd}`;
}

export function parseReportRef(ref: string): { threadId: string; fromEnd: number } | undefined {
  const match = /^report:(.+):(\d+)$/.exec(ref);
  return match === null ? undefined : { threadId: match[1]!, fromEnd: Number(match[2]) };
}

export const THREAD_BRIEF_REF = 'brief';

export function previewText(markdown: string): string {
  const paragraph = markdown.trim().split(/\n\s*\n/, 1)[0] ?? '';
  return paragraph
    .replaceAll(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replaceAll(/`+/g, '')
    .replaceAll(/\*\*|__/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim();
}
