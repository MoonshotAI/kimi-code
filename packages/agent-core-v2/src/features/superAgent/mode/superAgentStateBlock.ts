import type { TicketStage } from '../core/stage';
import { stageText } from '../tools/shared';

export interface SuperAgentStateCounts {
  readonly open: number;
  readonly ended: number;
  readonly attention: number;
  readonly review: number;
  readonly working: number;
  readonly idle: number;
}

export interface SuperAgentStateSpaceView {
  readonly id: string;
  readonly name: string;
  readonly open: number;
}

export interface SuperAgentStateTicket {
  readonly title: string;
  readonly stage: string;
  readonly spaceId?: string;
  readonly spaceName?: string;
}

export interface SuperAgentStateTicketView {
  readonly ticket: {
    readonly id: string;
    readonly title: string;
    readonly spaceId?: string;
    readonly ended?: unknown;
  };
  readonly stage: TicketStage;
}

export interface SuperAgentStateSnapshot {
  readonly counts: SuperAgentStateCounts;
  readonly tickets: ReadonlyMap<string, SuperAgentStateTicket>;
  readonly spaces: readonly SuperAgentStateSpaceView[];
}

export function superAgentStateSnapshot(
  counts: SuperAgentStateCounts,
  views: readonly SuperAgentStateTicketView[],
  spaces: readonly SuperAgentStateSpaceView[] = [],
): SuperAgentStateSnapshot {
  const spaceNames = new Map(spaces.map((space) => [space.id, space.name]));
  const tickets = new Map<string, SuperAgentStateTicket>();
  for (const view of views) {
    if (view.ticket.ended !== undefined) continue;
    const spaceId = view.ticket.spaceId;
    tickets.set(view.ticket.id, {
      title: view.ticket.title,
      stage: stageText(view.stage),
      ...(spaceId === undefined
        ? {}
        : { spaceId, spaceName: spaceNames.get(spaceId) ?? spaceId }),
    });
  }
  return { counts, tickets, spaces };
}

function countLine(counts: SuperAgentStateCounts): string {
  return [
    `tickets: ${String(counts.open)} open`,
    `${String(counts.attention)} waiting for a person`,
    `${String(counts.review)} ready for review`,
    `${String(counts.working)} working`,
    `${String(counts.idle)} idle`,
    `${String(counts.ended)} ended`,
  ].join(', ');
}

function spaceLine(spaces: readonly SuperAgentStateSpaceView[]): string | undefined {
  if (spaces.length === 0) return undefined;
  return `spaces: ${spaces
    .map((space) => `${space.name} (${String(space.open)} open)`)
    .join(', ')}`;
}

function ticketLine(id: string, ticket: SuperAgentStateTicket): string {
  const space = ticket.spaceName === undefined ? '' : ` [space ${ticket.spaceName}]`;
  return `- ${id}${space} [${ticket.stage}]: ${ticket.title}`;
}

export function renderSuperAgentStateFull(snapshot: SuperAgentStateSnapshot): string | undefined {
  if (snapshot.counts.open === 0) return undefined;
  const spaces = spaceLine(snapshot.spaces);
  const lines = ['<superagent-state>', countLine(snapshot.counts)];
  if (spaces !== undefined) lines.push(spaces);
  for (const [id, ticket] of [...snapshot.tickets].toSorted(([left], [right]) =>
    left.localeCompare(right),
  )) {
    lines.push(ticketLine(id, ticket));
  }
  lines.push('</superagent-state>');
  return lines.join('\n');
}

export function renderSuperAgentStateDelta(
  previous: SuperAgentStateSnapshot | undefined,
  current: SuperAgentStateSnapshot,
): string | undefined {
  if (previous === undefined) return renderSuperAgentStateFull(current);
  const lines: string[] = [];
  const ids = [...new Set([...previous.tickets.keys(), ...current.tickets.keys()])].toSorted(
    (left, right) => left.localeCompare(right),
  );
  for (const id of ids) {
    const before = previous.tickets.get(id);
    const after = current.tickets.get(id);
    if (before === undefined && after !== undefined) {
      lines.push(`+ ${ticketLine(id, after).slice(2)}`);
      continue;
    }
    if (before !== undefined && after === undefined) {
      lines.push(`- ${id}`);
      continue;
    }
    if (before !== undefined && after !== undefined) {
      if (
        before.stage === after.stage &&
        before.title === after.title &&
        before.spaceId === after.spaceId &&
        before.spaceName === after.spaceName
      ) {
        continue;
      }
      lines.push(`~ ${id} [${before.stage} -> ${after.stage}]: ${after.title}`);
    }
  }
  const countsChanged = JSON.stringify(previous.counts) !== JSON.stringify(current.counts);
  const spacesChanged = JSON.stringify(previous.spaces) !== JSON.stringify(current.spaces);
  if (lines.length === 0 && !countsChanged && !spacesChanged) return undefined;
  const spaces = spacesChanged ? spaceLine(current.spaces) : undefined;
  return [
    '<superagent-state-update>',
    countLine(current.counts),
    ...(spaces === undefined ? [] : [spaces]),
    ...lines,
    '</superagent-state-update>',
  ].join('\n');
}
