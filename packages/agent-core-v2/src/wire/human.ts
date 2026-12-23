import type { WireRecord } from './record';
import { AGENT_SWITCHED_TYPE } from './tree/tree';
import { WireTurnClock } from './turnClock';
import { isVisibleWireTurnAppend, matchWireTurnInputRecords } from './turnInput';

export const HUMAN_AGENT_DOMAIN = 'agent';

export const AGENT_WIRE_RECORD_TYPES: ReadonlySet<string> = new Set([
  AGENT_SWITCHED_TYPE,
  'agent.message.appended',
  'agent.turn.started',
  'agent.turn.ended',
  'agent.input.submitted',
  'agent.input.notified',
  'agent.input.reminded',
  'agent.input.steered',
  'agent.input.cancelled',
  'agent.queue.drained',
  'agent.input.drained',
  'agent.notifications.drained',
  'context.append_message',
  'context.append_loop_event',
  'context.apply_compaction',
  'context.clear',
  'context.undo',
  'context.undone',
  'turn.prompt',
  'turn.steer',
  'turn.cancel',
  'turn.ended',
]);

const LEGACY_HUMAN_RECORD_PREFIX = 'human.';

export function isHumanRecordType(type: string): boolean {
  return AGENT_WIRE_RECORD_TYPES.has(type) || type.startsWith(LEGACY_HUMAN_RECORD_PREFIX);
}

export function humanRecordType(domain: string, type: string): string {
  return `${domain}.${type}`;
}

export function humanEventType(recordType: string, domain: string): string | undefined {
  if (recordType === AGENT_SWITCHED_TYPE) return undefined;
  for (const prefix of [`${domain}.`, `${LEGACY_HUMAN_RECORD_PREFIX}${domain}.`]) {
    if (!recordType.startsWith(prefix)) continue;
    const type = recordType.slice(prefix.length);
    return type.length === 0 ? undefined : type;
  }
  return undefined;
}

interface LegacyTurnSegment {
  readonly sourceTurnId: number;
  readonly turnId: number;
  readonly steps: Map<number, number>;
}

export function normalizeLegacyTurnSteerRecords(records: readonly WireRecord[], sourceIndexes?: number[]): WireRecord[] {
  const appendIndexBySteer = new Map<number, number>();
  if (records.some((record) => record.type === 'turn.steer')) {
    for (const match of matchWireTurnInputRecords(records, true)) {
      if (match.inputIndex === undefined || records[match.inputIndex]!.type !== 'turn.steer') continue;
      appendIndexBySteer.set(match.inputIndex, match.appendIndex);
    }
  }
  return createTurnNormalizer()(records, sourceIndexes, appendIndexBySteer);
}

export function createTurnNormalizer() {
  const segments = new Map<number, LegacyTurnSegment>();
  const clock = new WireTurnClock();
  let active: LegacyTurnSegment | undefined;

  return function normalize(records: readonly WireRecord[], sourceIndexes?: number[], appendIndexBySteer?: ReadonlyMap<number, number>): WireRecord[] {
    const normalized: WireRecord[] = [];
    let sourceIndex = 0;
    const emit = (record: WireRecord): void => {
      normalized.push(record);
      sourceIndexes?.push(sourceIndex);
    };
    const recordTurnId = (record: WireRecord): number | undefined => {
      const value = record['turnId'];
      return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
    };
    const startTurn = (sourceTurnId: number | undefined, record: WireRecord, turnId: number): void => {
      const key = sourceTurnId ?? turnId;
      active = { sourceTurnId: key, turnId, steps: new Map() };
      segments.set(key, active);
      emit({ ...record, turnId });
    };

    const moveLegacySteerBeforeAppend = (index: number, generatedCount: number): void => {
      const appendIndex = appendIndexBySteer?.get(index);
      if (appendIndex !== index - 1 || !isVisibleWireTurnAppend(records[appendIndex]!)) return;
      if (sourceIndexes !== undefined) {
        const moved = sourceIndexes.splice(-generatedCount, generatedCount);
        sourceIndexes.splice(sourceIndexes.length - 1, 0, ...moved);
      }
      const generated = normalized.splice(-generatedCount, generatedCount);
      normalized.splice(normalized.length - 1, 0, ...generated);
    };

    for (const [index, record] of records.entries()) {
      sourceIndex = index;
      if (record.type === 'turn.prompt') {
        const sourceTurnId = recordTurnId(record);
        startTurn(sourceTurnId, record, clock.assignPrompt(sourceTurnId));
        continue;
      }
      if (record.type === 'turn.steer') {
        const sourceTurnId = recordTurnId(record) ?? active?.sourceTurnId;
        const current = sourceTurnId === undefined ? active : segments.get(sourceTurnId);
        if (current !== undefined) {
          const endedTurnId = current.turnId ?? sourceTurnId;
          emit({
            type: 'turn.ended',
            agentId: record['agentId'],
            turnId: endedTurnId,
            reason: 'completed',
            time: record.time,
          });
          if (endedTurnId !== undefined) clock.observe(endedTurnId);
        }
        const turnId = current === undefined ? clock.assignPrompt(sourceTurnId) : clock.assignSteer();
        const promptIds = record['promptIds'];
        const firstPromptId = Array.isArray(promptIds) && typeof promptIds[0] === 'string' ? promptIds[0] : undefined;
        startTurn(sourceTurnId ?? turnId, {
          type: 'turn.prompt',
          agentId: record['agentId'],
          input: record['input'],
          origin: record['origin'],
          promptId: typeof record['messageId'] === 'string' ? record['messageId'] : firstPromptId,
          turnId,
          trigger: 'notify',
          time: record.time,
        }, turnId);
        moveLegacySteerBeforeAppend(index, current === undefined ? 1 : 2);
        continue;
      }
      if (record.type === 'turn.ended') {
        const sourceTurnId = recordTurnId(record);
        const segment = sourceTurnId === undefined ? active : segments.get(sourceTurnId);
        const turnId = segment?.turnId ?? sourceTurnId;
        emit({ ...record, turnId });
        if (turnId !== undefined) clock.observe(turnId);
        if (sourceTurnId === undefined || active === segment) active = undefined;
        continue;
      }
      if (record.type === 'turn.cancel') {
        const sourceTurnId = recordTurnId(record);
        const segment = sourceTurnId === undefined ? active : segments.get(sourceTurnId);
        const turnId = segment?.turnId ?? sourceTurnId;
        if (record['target'] !== undefined && typeof turnId === 'number') clock.cancelQueued(turnId);
        emit(segment === undefined ? record : { ...record, turnId: segment.turnId });
        continue;
      }
      if (record.type === 'context.append_loop_event') {
        const event = record['event'];
        if (typeof event !== 'object' || event === null || Array.isArray(event)) {
          emit(record);
          continue;
        }
        const value = event as Record<string, unknown>;
        const sourceTurnId = typeof value['turnId'] === 'string' ? Number.parseInt(value['turnId'], 10) : Number.NaN;
        const segment = Number.isInteger(sourceTurnId) ? segments.get(sourceTurnId) : undefined;
        if (segment === undefined) {
          emit(record);
          continue;
        }
        const sourceStep = typeof value['step'] === 'number' && Number.isInteger(value['step']) ? value['step'] : undefined;
        let step = sourceStep;
        if (sourceStep !== undefined) {
          step = segment.steps.get(sourceStep);
          if (step === undefined) {
            step = segment.steps.size + 1;
            segment.steps.set(sourceStep, step);
          }
        }
        emit({
          ...record,
          event: { ...value, turnId: String(segment.turnId), step },
        });
        clock.observe(segment.turnId);
        continue;
      }
      emit(record);
    }
    return normalized;
  };
}
