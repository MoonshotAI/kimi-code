import type { WireRecord } from './record';
import { WireTurnClock } from './turnClock';

const WIRE_TURN_CLOCK_ONLY = Symbol('wire.turn.clock-only');

export function markWireTurnClockOnly(record: WireRecord): WireRecord {
  return { ...record, [WIRE_TURN_CLOCK_ONLY]: true };
}

export function isWireTurnClockOnly(record: WireRecord): boolean {
  return (record as WireRecord & { readonly [WIRE_TURN_CLOCK_ONLY]?: boolean })[WIRE_TURN_CLOCK_ONLY] === true;
}

export interface WireTurnInputMatch {
  readonly appendIndex: number;
  readonly inputIndex?: number;
  readonly visibleTurnIndex: number;
  readonly turnId?: number;
}

export function matchWireTurnInputRecords(
  records: readonly WireRecord[],
  allUserMessages = false,
): WireTurnInputMatch[] {
  const inputIndices: number[] = [];
  const appends: {
    readonly record: WireRecord;
    readonly index: number;
    readonly visibleTurnIndex: number;
  }[] = [];
  const turnIds = new Map<number, number>();
  const clock = new WireTurnClock();
  let currentTurnId: number | undefined;
  let visibleTurnIndex = 0;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    if (
      record.type === 'context.undo' ||
      record.type === 'context.clear' ||
      record.type === 'context.apply_compaction'
    ) {
      currentTurnId = undefined;
    }
    if (record.type === 'turn.cancel') {
      const turnId = record['turnId'];
      if (record['target'] !== undefined && typeof turnId === 'number') clock.cancelQueued(turnId);
      continue;
    }
    if (record.type === 'turn.prompt') {
      const explicitTurnId = record['turnId'];
      const turnId = clock.assignPrompt(typeof explicitTurnId === 'number' ? explicitTurnId : undefined);
      currentTurnId = turnId;
      turnIds.set(index, turnId);
    } else if (record.type === 'turn.steer') {
      const explicitTurnId = record['turnId'];
      const turnId = typeof explicitTurnId === 'number' ? explicitTurnId : currentTurnId;
      if (turnId !== undefined) turnIds.set(index, turnId);
    }
    const isInput = allUserMessages
      ? record.type === 'turn.prompt' || record.type === 'turn.steer'
      : isVisibleWireTurnInput(record);
    if (isInput && !isWireTurnClockOnly(record)) inputIndices.push(index);
    const isAppend = allUserMessages
      ? record.type === 'context.append_message' &&
        wireRecordObject(record['message'])?.['role'] === 'user'
      : isVisibleWireTurnAppend(record);
    if (!isAppend) continue;
    appends.push({ record, index, visibleTurnIndex });
    visibleTurnIndex += 1;
  }
  if (allUserMessages) {
    return matchAllUserWireTurnInputs(records, inputIndices, appends, turnIds);
  }
  const unused = [...inputIndices];
  const matches: WireTurnInputMatch[] = [];
  for (const append of appends) {
    const exact = unused.findIndex(
      (index) =>
        (records[index]!.type !== 'turn.prompt' || index < append.index) &&
        wireTurnInputMatches(records[index]!, append.record, true, allUserMessages),
    );
    const matchAt = exact !== -1
      ? exact
      : unused.findIndex(
          (index) =>
            (records[index]!.type !== 'turn.prompt' || index < append.index) &&
            wireTurnInputMatches(records[index]!, append.record, false, allUserMessages),
        );
    const inputIndex = matchAt === -1 ? undefined : unused.splice(matchAt, 1)[0];
    matches.push({
      appendIndex: append.index,
      inputIndex,
      visibleTurnIndex: append.visibleTurnIndex,
      turnId: inputIndex === undefined ? undefined : turnIds.get(inputIndex),
    });
  }
  return matches;
}

interface WireTurnAppendEntry {
  readonly record: WireRecord;
  readonly index: number;
  readonly visibleTurnIndex: number;
}

interface MatchCandidateBucket {
  readonly items: number[];
  head: number;
}

function matchAllUserWireTurnInputs(
  records: readonly WireRecord[],
  inputIndices: readonly number[],
  appends: readonly WireTurnAppendEntry[],
  turnIds: ReadonlyMap<number, number>,
): WireTurnInputMatch[] {
  const kindAll = new Map<unknown, MatchCandidateBucket>();
  const kindNoId = new Map<unknown, MatchCandidateBucket>();
  const contentAll = new Map<unknown, Map<string | undefined, MatchCandidateBucket>>();
  const contentNoId = new Map<unknown, Map<string | undefined, MatchCandidateBucket>>();
  const byId = new Map<string, MatchCandidateBucket>();

  for (const index of inputIndices) {
    const record = records[index]!;
    const kind = wireTurnInputOriginKind(record['origin']);
    const contentKey = JSON.stringify(record['input']);
    pushCandidate(kindAll, kind, index);
    pushNestedCandidate(contentAll, kind, contentKey, index);
    const inputId = wireInputId(record);
    if (inputId !== undefined) {
      pushCandidateToMap(byId, inputId, index);
    } else {
      pushCandidate(kindNoId, kind, index);
      pushNestedCandidate(contentNoId, kind, contentKey, index);
    }
  }

  const used = new Uint8Array(records.length);
  const matches: WireTurnInputMatch[] = [];
  for (const append of appends) {
    const message = wireRecordObject(append.record['message'])!;
    const messageId = typeof message['id'] === 'string' ? message['id'] : undefined;
    const kind = wireTurnInputOriginKind(message['origin']);
    let matchedIndex: number;
    if (messageId === undefined) {
      matchedIndex = nextCandidate(records, contentAll.get(kind)?.get(JSON.stringify(message['content'])), append.index, used);
      if (matchedIndex === -1) {
        matchedIndex = nextCandidate(records, kindAll.get(kind), append.index, used);
      }
    } else {
      const byIdCandidate = nextCandidate(records, byId.get(messageId), append.index, used);
      const contentCandidate = nextCandidate(
        records,
        contentNoId.get(kind)?.get(JSON.stringify(message['content'])),
        append.index,
        used,
      );
      matchedIndex =
        byIdCandidate !== -1 && contentCandidate !== -1
          ? Math.min(byIdCandidate, contentCandidate)
          : Math.max(byIdCandidate, contentCandidate);
      if (matchedIndex === -1) {
        matchedIndex = nextCandidate(records, kindNoId.get(kind), append.index, used);
      }
    }
    const inputIndex = matchedIndex === -1 ? undefined : matchedIndex;
    if (inputIndex !== undefined) used[inputIndex] = 1;
    matches.push({
      appendIndex: append.index,
      inputIndex,
      visibleTurnIndex: append.visibleTurnIndex,
      turnId: inputIndex === undefined ? undefined : turnIds.get(inputIndex),
    });
  }
  return matches;
}

function wireInputId(record: WireRecord): string | undefined {
  if (record.type === 'turn.steer') {
    return typeof record['messageId'] === 'string' ? record['messageId'] : undefined;
  }
  return typeof record['promptId'] === 'string' ? record['promptId'] : undefined;
}

function pushCandidate(
  map: Map<unknown, MatchCandidateBucket>,
  kind: unknown,
  index: number,
): void {
  const bucket = map.get(kind) ?? { items: [], head: 0 };
  map.set(kind, bucket);
  bucket.items.push(index);
}

function pushCandidateToMap(
  map: Map<string, MatchCandidateBucket>,
  id: string,
  index: number,
): void {
  const bucket = map.get(id) ?? { items: [], head: 0 };
  map.set(id, bucket);
  bucket.items.push(index);
}

function pushNestedCandidate(
  map: Map<unknown, Map<string | undefined, MatchCandidateBucket>>,
  kind: unknown,
  contentKey: string | undefined,
  index: number,
): void {
  const byContent = map.get(kind) ?? new Map<string | undefined, MatchCandidateBucket>();
  map.set(kind, byContent);
  const bucket = byContent.get(contentKey) ?? { items: [], head: 0 };
  byContent.set(contentKey, bucket);
  bucket.items.push(index);
}

function nextCandidate(
  records: readonly WireRecord[],
  bucket: MatchCandidateBucket | undefined,
  appendIndex: number,
  used: Uint8Array,
): number {
  if (bucket === undefined) return -1;
  const items = bucket.items;
  let head = bucket.head;
  while (head < items.length && used[items[head]!] === 1) head += 1;
  bucket.head = head;
  for (let i = head; i < items.length; i += 1) {
    const index = items[i]!;
    if (used[index] === 1) continue;
    if (records[index]!.type === 'turn.prompt' && index >= appendIndex) continue;
    return index;
  }
  return -1;
}

function isVisibleWireTurnInput(record: WireRecord): boolean {
  if (record.type !== 'turn.prompt' && record.type !== 'turn.steer') return false;
  const origin = wireRecordObject(record['origin']);
  switch (origin?.['kind']) {
    case 'user':
      return true;
    case 'skill_activation':
    case 'plugin_command':
      return origin?.['trigger'] === 'user-slash';
    case 'shell_command':
      return origin?.['phase'] === 'input';
    default:
      return false;
  }
}

export function isVisibleWireTurnAppend(record: WireRecord): boolean {
  if (record.type !== 'context.append_message') return false;
  const message = wireRecordObject(record['message']);
  if (message === undefined || message['role'] !== 'user') return false;
  const origin = wireRecordObject(message['origin']);
  switch (origin?.['kind']) {
    case undefined:
    case 'user':
      return true;
    case 'skill_activation':
    case 'plugin_command':
      return origin?.['trigger'] === 'user-slash';
    case 'shell_command':
      return origin?.['phase'] === 'input';
    default:
      return false;
  }
}

function wireTurnInputMatches(
  inputRecord: WireRecord,
  turnRecord: WireRecord,
  compareContent: boolean,
  anyOrigin: boolean,
): boolean {
  if (inputRecord.type !== 'turn.prompt' && inputRecord.type !== 'turn.steer') return false;
  if (turnRecord.type !== 'context.append_message') return false;
  const message = wireRecordObject(turnRecord['message']);
  if (message === undefined || message['role'] !== 'user') return false;
  if (!anyOrigin) {
    const inputKind = wireRecordObject(inputRecord['origin'])?.['kind'];
    if (typeof inputKind !== 'string') return false;
    const messageKind = wireRecordObject(message['origin'])?.['kind'];
    if (messageKind !== undefined && typeof messageKind !== 'string') return false;
    if (
      inputKind === 'user'
        ? messageKind !== undefined && messageKind !== 'user'
        : inputKind !== messageKind
    ) {
      return false;
    }
  }
  const messageId = typeof message['id'] === 'string' ? message['id'] : undefined;
  const steerMessageId =
    inputRecord.type === 'turn.steer' && typeof inputRecord['messageId'] === 'string'
      ? inputRecord['messageId']
      : undefined;
  if (steerMessageId !== undefined && messageId !== undefined) {
    return steerMessageId === messageId;
  }
  const promptId =
    inputRecord.type === 'turn.prompt' && typeof inputRecord['promptId'] === 'string'
      ? inputRecord['promptId']
      : undefined;
  if (promptId !== undefined && messageId !== undefined) return promptId === messageId;
  if (anyOrigin) {
    const inputKind = wireTurnInputOriginKind(inputRecord['origin']);
    const messageKind = wireTurnInputOriginKind(message['origin']);
    if (inputKind !== messageKind) return false;
  }
  return (
    !compareContent ||
    JSON.stringify(inputRecord['input']) === JSON.stringify(message['content'])
  );
}

function wireTurnInputOriginKind(value: unknown): unknown {
  const origin = wireRecordObject(value);
  const kind = origin?.['kind'];
  if ((kind === 'skill_activation' || kind === 'plugin_command') && typeof origin?.['trigger'] !== 'string') {
    return 'user';
  }
  if (kind === 'shell_command' && typeof origin?.['phase'] !== 'string') return 'user';
  return kind ?? 'user';
}

export function wireRecordObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
