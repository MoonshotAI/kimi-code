import type { ServicesAccessor } from '#/_base/di/instantiation';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { formatVerdictEvidenceLines, renderVerdictSummary } from '../bunny/verdict';
import type { TicketStage } from '../core/stage';
import type { SuperAgentTicketView } from '../engine/ports';
import {
  SUPERAGENT_ASSIGNMENT_META_KEY,
  SUPERAGENT_TICKET_META_KEY,
} from '../execution/sessionHost';

export const SUPERAGENT_NO_TICKET_BINDING =
  'This session is not bound to a superagent ticket, so the call was ignored. Report the situation to the person through the question channel of SuperAgentReport if work cannot continue.';

export function profileNameOf(accessor: ServicesAccessor): string | undefined {
  return accessor.get(IAgentLoopService).data().profileName;
}

export function profileIs(accessor: ServicesAccessor, profile: string): boolean {
  return profileNameOf(accessor) === profile;
}

async function boundMetaValue(
  metadata: ISessionMetadata,
  key: string,
): Promise<string | undefined> {
  const meta = await metadata.read();
  const value = meta.custom?.[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function boundTicketId(metadata: ISessionMetadata): Promise<string | undefined> {
  return boundMetaValue(metadata, SUPERAGENT_TICKET_META_KEY);
}

export function boundAssignmentId(metadata: ISessionMetadata): Promise<string | undefined> {
  return boundMetaValue(metadata, SUPERAGENT_ASSIGNMENT_META_KEY);
}

export function stageText(stage: TicketStage): string {
  if (stage.stage === 'person') return `person/${stage.action}`;
  if (stage.stage === 'working' && stage.action !== undefined) return `working/${stage.action}`;
  return stage.stage;
}

export function renderTicket(ticketId: string, view: SuperAgentTicketView): string {
  const ticket = view.ticket;
  const lines = [
    `ticket ${ticket.id}: ${ticket.title}`,
    `stage: ${stageText(view.stage)}`,
    `scope: ${ticket.scope}`,
    ...(ticket.spaceId === undefined ? [] : [`space: ${ticket.spaceId}`]),
    `mandate: ${ticket.mandate.id} (${ticket.mandate.strength}, policy ${ticket.mandate.policyVersion}, via ${ticket.mandate.basis.via})`,
    `requested by: ${ticket.mandate.actor.id}`,
    `threads: ${ticket.subscriptions.join(', ')}`,
  ];
  if (view.worktree !== undefined) {
    lines.push(`worktree: ${view.worktree.path}`);
    lines.push(`branch: ${view.worktree.branch}`);
  }
  const assignment = ticket.assignment;
  if (assignment !== undefined) {
    lines.push(
      `assignment: ${assignment.id} (${assignment.state}, worker ${assignment.workerSessionId || 'unassigned'})`,
    );
  }
  const report = ticket.latestReport;
  if (report !== undefined) {
    lines.push(`latest report: ${report.state} at ${new Date(report.at).toISOString()}`);
    lines.push(`summary: ${report.summary}`);
    if (report.question !== undefined) lines.push(`question: ${report.question}`);
    lines.push(...formatVerdictEvidenceLines(report.evidence));
  }
  const history = ticket.reportHistory ?? [];
  if (history.length > 0) {
    lines.push(`reports: ${String(history.length)}`);
    for (const entry of history) {
      const question = entry.question === undefined ? '' : ` | question: ${entry.question}`;
      lines.push(
        `- ${entry.state} at ${new Date(entry.at).toISOString()}: ${entry.summary}${question}`,
      );
    }
  }
  if (ticket.attention !== undefined) {
    lines.push(
      `attention: ${ticket.attention.status} since ${new Date(ticket.attention.since).toISOString()}`,
    );
    lines.push(`question: ${ticket.attention.question}`);
    if (ticket.attention.answer !== undefined) lines.push(`answer: ${ticket.attention.answer}`);
  }
  if (ticket.deliveryError !== undefined) lines.push(`delivery error: ${ticket.deliveryError}`);
  if (ticket.ended !== undefined) {
    lines.push(`ended: ${ticket.ended.outcome} at ${new Date(ticket.ended.at).toISOString()}`);
    lines.push(`reason: ${ticket.ended.reason}`);
    if (ticket.ended.verdict !== undefined) {
      lines.push(renderVerdictSummary(ticket.ended.verdict));
    }
  }
  return lines.join('\n');
}
