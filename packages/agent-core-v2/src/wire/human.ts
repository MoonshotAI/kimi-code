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
  ended: boolean;
}

export function normalizeLegacyTurnSteerRecords(records: readonly WireRecord[]): WireRecord[] {
  const appendIndexBySteer = new Map<number, number>();
  if (records.some((record) => record.type === 'turn.steer')) {
    for (const match of matchWireTurnInputRecords(records, true)) {
      if (match.inputIndex === undefined || records[match.inputIndex]!.type !== 'turn.steer') continue;
      appendIndexBySteer.set(match.inputIndex, match.appendIndex);
    }
  }
  const normalized: WireRecord[] = [];
  const segments = new Map<number, LegacyTurnSegment>();
  const clock = new WireTurnClock();
  let active: LegacyTurnSegment | undefined;
  let openPhysicalStepUuid: string | undefined;
  const pendingSteers: Array<{ readonly record: WireRecord; readonly index: number }> = [];
  const suppressPhysicalEndForSource = new Set<number>();
  let lastSteerPrompt:
    | {
        readonly promptRecord: WireRecord;
        readonly steerIndex: number;
        readonly promptIds: readonly string[];
        readonly inputs: readonly unknown[];
      }
    | undefined;

  const steerPromptIdsOf = (record: WireRecord): string[] => {
    const ids: string[] = [];
    if (typeof record['messageId'] === 'string') ids.push(record['messageId']);
    const promptIds = record['promptIds'];
    if (Array.isArray(promptIds)) {
      for (const id of promptIds) {
        if (typeof id === 'string' && !ids.includes(id)) ids.push(id);
      }
    }
    return ids;
  };

  const mergeIntoLastSteerPrompt = (record: WireRecord): boolean => {
    if (lastSteerPrompt === undefined) return false;
    const at = normalized.indexOf(lastSteerPrompt.promptRecord);
    if (at < 0) return false;
    const promptIds = [...lastSteerPrompt.promptIds];
    for (const id of steerPromptIdsOf(record)) {
      if (!promptIds.includes(id)) promptIds.push(id);
    }
    const recordInputs: readonly unknown[] = Array.isArray(record['input']) ? (record['input'] as readonly unknown[]) : [];
    const inputs = [...lastSteerPrompt.inputs, ...recordInputs];
    const replacement: WireRecord = {
      ...lastSteerPrompt.promptRecord,
      input: inputs,
      ...(promptIds.length > 0 ? { promptIds } : {}),
      time: record.time,
    };
    normalized[at] = replacement;
    lastSteerPrompt = { ...lastSteerPrompt, promptRecord: replacement, promptIds, inputs };
    suppressPhysicalEndForSource.clear();
    return true;
  };

  const recordTurnId = (record: WireRecord): number | undefined => {
    const value = record['turnId'];
    return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
  };
  const startTurn = (sourceTurnId: number | undefined, record: WireRecord, turnId: number): void => {
    const key = sourceTurnId ?? turnId;
    active = { sourceTurnId: key, turnId, steps: new Map(), ended: false };
    segments.set(key, active);
    normalized.push({ ...record, turnId });
  };

  const moveLegacySteerBeforeAppend = (index: number, generatedCount: number): void => {
    const appendIndex = appendIndexBySteer.get(index);
    if (appendIndex !== index - 1 || !isVisibleWireTurnAppend(records[appendIndex]!)) return;
    const generated = normalized.splice(-generatedCount, generatedCount);
    normalized.splice(normalized.length - 1, 0, ...generated);
  };

  const emitSteerBoundary = (record: WireRecord, index: number, deferPhysicalEnd: boolean): void => {
    if (mergeIntoLastSteerPrompt(record)) return;
    const before = normalized.length;
    const sourceTurnId = recordTurnId(record) ?? active?.sourceTurnId;
    const current = sourceTurnId === undefined ? active : segments.get(sourceTurnId);
    if (current !== undefined && !current.ended) {
      const endedTurnId = current.turnId ?? sourceTurnId;
      current.ended = true;
      normalized.push({
        type: 'turn.ended',
        agentId: record['agentId'],
        turnId: endedTurnId,
        reason: 'completed',
        time: record.time,
      });
      if (endedTurnId !== undefined) clock.observe(endedTurnId);
      if (deferPhysicalEnd) suppressPhysicalEndForSource.add(current.sourceTurnId);
    }
    const turnId = current === undefined ? clock.assignPrompt(sourceTurnId) : clock.assignSteer();
    const promptIds = steerPromptIdsOf(record);
    const firstPromptId = typeof record['messageId'] === 'string' ? record['messageId'] : promptIds[0];
    startTurn(sourceTurnId ?? turnId, {
      type: 'turn.prompt',
      agentId: record['agentId'],
      input: record['input'],
      origin: record['origin'],
      promptId: firstPromptId,
      turnId,
      trigger: 'notify',
      time: record.time,
    }, turnId);
    const promptRecord = normalized[normalized.length - 1]!;
    if (deferPhysicalEnd) {
      lastSteerPrompt = {
        promptRecord,
        steerIndex: index,
        promptIds,
        inputs: Array.isArray(record['input']) ? [...(record['input'] as readonly unknown[])] : [],
      };
    }
    moveLegacySteerBeforeAppend(index, normalized.length - before);
  };

  const flushPendingSteers = (): void => {
    if (pendingSteers.length === 0) return;
    const deferred = pendingSteers.splice(0, pendingSteers.length);
    for (const [position, steer] of deferred.entries()) {
      emitSteerBoundary(steer.record, steer.index, position === 0);
    }
  };

  for (const [index, record] of records.entries()) {
    if (record.type === 'turn.steer') {
      if (openPhysicalStepUuid !== undefined) {
        pendingSteers.push({ record, index });
        continue;
      }
      emitSteerBoundary(record, index, false);
      continue;
    }
    if (record.type === 'context.append_loop_event') {
      const event = record['event'];
      if (typeof event !== 'object' || event === null || Array.isArray(event)) {
        normalized.push(record);
        continue;
      }
      const value = event as Record<string, unknown>;
      if (value['type'] === 'step.begin' && typeof value['uuid'] === 'string') {
        openPhysicalStepUuid = value['uuid'];
        suppressPhysicalEndForSource.clear();
        lastSteerPrompt = undefined;
      }
      const sourceTurnId = typeof value['turnId'] === 'string' ? Number.parseInt(value['turnId'], 10) : Number.NaN;
      const segment = Number.isInteger(sourceTurnId) ? segments.get(sourceTurnId) : undefined;
      if (segment === undefined) {
        normalized.push(record);
        if (value['type'] === 'step.end') {
          openPhysicalStepUuid = undefined;
          flushPendingSteers();
        }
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
      normalized.push({
        ...record,
        event: { ...value, turnId: String(segment.turnId), step },
      });
      clock.observe(segment.turnId);
      if (value['type'] === 'step.end') {
        openPhysicalStepUuid = undefined;
        flushPendingSteers();
      }
      continue;
    }
    if (
      pendingSteers.length > 0 &&
      (
        record.type === 'turn.prompt' ||
        record.type === 'context.clear' ||
        record.type === 'context.apply_compaction' ||
        record.type === 'context.undo' ||
        record.type === AGENT_SWITCHED_TYPE ||
        (record.type === 'context.append_message' && isVisibleWireTurnAppend(record))
      )
    ) {
      openPhysicalStepUuid = undefined;
      flushPendingSteers();
    }
    if (
      lastSteerPrompt !== undefined &&
      (
        record.type === 'turn.prompt' ||
        record.type === 'turn.ended' ||
        record.type === 'context.clear' ||
        record.type === 'context.apply_compaction' ||
        record.type === 'context.undo' ||
        record.type === AGENT_SWITCHED_TYPE ||
        (record.type === 'context.append_message' &&
          (index === appendIndexBySteer.get(lastSteerPrompt.steerIndex) || isVisibleWireTurnAppend(record)))
      )
    ) {
      lastSteerPrompt = undefined;
      if (record.type === 'context.append_message') suppressPhysicalEndForSource.clear();
    }
    if (record.type === 'turn.prompt') {
      const sourceTurnId = recordTurnId(record);
      startTurn(sourceTurnId, record, clock.assignPrompt(sourceTurnId));
      continue;
    }
    if (record.type === 'turn.ended') {
      const sourceTurnId = recordTurnId(record);
      if (sourceTurnId !== undefined && suppressPhysicalEndForSource.has(sourceTurnId)) {
        suppressPhysicalEndForSource.delete(sourceTurnId);
        if (record['reason'] === undefined || record['reason'] === 'completed') continue;
      }
      const segment = sourceTurnId === undefined ? active : segments.get(sourceTurnId);
      const turnId = segment?.turnId ?? sourceTurnId;
      normalized.push({ ...record, turnId });
      if (segment !== undefined) segment.ended = true;
      if (turnId !== undefined) clock.observe(turnId);
      if (sourceTurnId === undefined || active === segment) active = undefined;
      continue;
    }
    if (record.type === 'turn.cancel') {
      const sourceTurnId = recordTurnId(record);
      const segment = sourceTurnId === undefined ? active : segments.get(sourceTurnId);
      const turnId = segment?.turnId ?? sourceTurnId;
      if (record['target'] !== undefined && typeof turnId === 'number') clock.cancelQueued(turnId);
      normalized.push(segment === undefined ? record : { ...record, turnId: segment.turnId });
      continue;
    }
    normalized.push(record);
  }
  flushPendingSteers();
  return normalized;
}
