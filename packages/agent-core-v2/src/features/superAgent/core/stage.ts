import type { Assignment, Ticket } from './model';

export type TicketStage =
  | { readonly stage: 'ended' }
  | {
      readonly stage: 'person';
      readonly action: 'delivery' | 'answer' | 'review' | 'blocked' | 'failed';
    }
  | { readonly stage: 'working'; readonly action?: 'queued' }
  | { readonly stage: 'idle' };

export function latestAssignment(ticket: Ticket): Assignment | undefined {
  return ticket.assignment;
}

export function waitsForPerson(ticket: Ticket): boolean {
  const report = ticket.latestReport;
  if (report === undefined) return false;
  if (report.state !== 'blocked' && report.state !== 'failed') return false;
  return (ticket.lastHumanInputAt ?? 0) <= report.at;
}

export function ticketStage(ticket: Ticket): TicketStage {
  if (ticket.ended !== undefined) return { stage: 'ended' };
  if (ticket.deliveryError !== undefined) return { stage: 'person', action: 'delivery' };
  if (ticket.attention?.status === 'pending') return { stage: 'person', action: 'answer' };
  const assignment = latestAssignment(ticket);
  const report = ticket.latestReport;
  if (report?.state === 'ready') return { stage: 'person', action: 'review' };
  if ((report?.state === 'blocked' || report?.state === 'failed') && waitsForPerson(ticket)) {
    return { stage: 'person', action: report.state };
  }
  if (assignment === undefined || assignment.state === 'pending') {
    return { stage: 'working', action: 'queued' };
  }
  if (report?.state === 'waiting' || assignment.state === 'ended') return { stage: 'idle' };
  return { stage: 'working' };
}

export function canRetry(ticket: Ticket): boolean {
  return ticket.ended === undefined && (waitsForPerson(ticket) || ticket.deliveryError !== undefined);
}
