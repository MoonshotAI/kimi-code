import type { Effect, Ticket } from '../core/model';

export interface CoalescedNotifyBatch {
  readonly sessionId: string;
  readonly effectIds: readonly string[];
  readonly ticketIds: readonly string[];
  readonly text: string;
}

interface PendingNotifyEntry {
  readonly effectId: string;
  readonly ticketId: string;
  readonly text: string;
  readonly dueAt: number;
}

function explicitNotifySessionId(effect: Effect): string | undefined {
  if (effect.kind !== 'notify') return undefined;
  const raw = effect.payload['sessionId'];
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}

function effectTicketId(effect: Effect): string | undefined {
  const raw = effect.payload['ticketId'];
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}

function effectText(effect: Effect): string {
  const raw = effect.payload['text'];
  return typeof raw === 'string' ? raw : '';
}

export function collectNotifyBatchForSession(
  effects: Readonly<Record<string, Effect>>,
  tickets: Readonly<Record<string, Ticket>>,
  anchor: Effect,
  now: number,
): CoalescedNotifyBatch | undefined {
  const sessionId = explicitNotifySessionId(anchor);
  const anchorTicketId = effectTicketId(anchor);
  if (sessionId === undefined || anchorTicketId === undefined) return undefined;

  const matching: PendingNotifyEntry[] = [];
  for (const candidate of Object.values(effects)) {
    if (candidate.kind !== 'notify') continue;
    if (candidate.dueAt > now) continue;
    if (explicitNotifySessionId(candidate) !== sessionId) continue;
    const ticketId = effectTicketId(candidate);
    if (ticketId === undefined || tickets[ticketId] === undefined) continue;
    matching.push({
      effectId: candidate.id,
      ticketId,
      text: effectText(candidate),
      dueAt: candidate.dueAt,
    });
  }

  if (matching.length === 0) return undefined;

  const ordered = matching.toSorted(
    (left, right) => left.dueAt - right.dueAt || left.effectId.localeCompare(right.effectId),
  );
  const seen = new Set<string>();
  const uniqueTexts: string[] = [];
  const ticketIds: string[] = [];
  const effectIds: string[] = [];

  for (const item of ordered) {
    effectIds.push(item.effectId);
    const dedupeKey = `${item.ticketId}\u0000${item.text}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    if (!ticketIds.includes(item.ticketId)) ticketIds.push(item.ticketId);
    if (item.text.length > 0) uniqueTexts.push(item.text);
  }

  const text =
    uniqueTexts.length <= 1
      ? (uniqueTexts[0] ?? effectText(anchor))
      : [
          `Super Agent batch notice (${String(uniqueTexts.length)} updates):`,
          uniqueTexts.join('\n\n---\n\n'),
        ].join('\n\n');

  return {
    sessionId,
    effectIds,
    ticketIds,
    text,
  };
}
