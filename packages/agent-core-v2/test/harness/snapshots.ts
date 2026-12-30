import type { FakeModel, RequestView, ViewMessage } from '@moonshot-ai/testkit/model';
import { expect } from 'vitest';

import { WIRE_PROTOCOL_VERSION } from '#/wire/migration/migration';

const IS_EVENT_ARRAY = Symbol('isEventArray');
const IS_MODEL_INPUT_SNAPSHOT = Symbol('isModelInputSnapshot');
const IS_MODEL_INPUTS_SNAPSHOT = Symbol('isModelInputsSnapshot');

export const DEFAULT_TEST_SYSTEM_PROMPT = 'You are a deterministic test agent.';

export interface RpcSnapshotEntry {
  readonly type: '[rpc]';
  readonly event: string;
  readonly args: unknown;
}

export interface WireSnapshotEntry {
  readonly type: '[wire]';
  readonly event: string;
  readonly args: unknown;
}

export type EventSnapshotEntry = WireSnapshotEntry | RpcSnapshotEntry;

export type EventSnapshot = ReturnType<typeof eventSnapshot>;

export function eventSnapshot(
  events: readonly EventSnapshotEntry[],
  labels: SnapshotLabels,
) {
  const normalized = events.map((event) => {
    let stableEvent = event;
    if (
      event.type === '[wire]' &&
      (event.event === 'tool_select.initialized' || event.event === 'tools.settled')
    ) {
      const args = event.args as { readonly tools: readonly { readonly name: string }[] };
      stableEvent = {
        ...event,
        args: { ...args, tools: args.tools.map((tool) => tool.name) },
      };
    }
    if (event.type === '[wire]' && event.event === 'llm.tools_snapshot') {
      const args = event.args as { readonly tools: readonly { readonly name: string }[] };
      stableEvent = {
        ...event,
        args: { ...args, hash: '<tools-hash>', tools: args.tools.map((tool) => tool.name) },
      };
    }
    if (event.type === '[rpc]' && event.event === 'tool.updated') {
      const args = event.args as { readonly taskId: string };
      stableEvent = { ...event, args: { ...args, taskId: '<taskId>' } };
    }
    if (
      event.type === '[wire]' &&
      event.event === 'llm.request' &&
      event.args !== null &&
      typeof event.args === 'object' &&
      'toolsHash' in event.args
    ) {
      stableEvent = { ...event, args: { ...event.args, toolsHash: '<tools-hash>' } };
    }
    if (event.type === '[rpc]' && event.args !== null && typeof event.args === 'object') {
      const args = event.args as {
        readonly tools?: readonly { readonly name: string }[];
        readonly toolsHash?: string;
        readonly taskId?: string;
      };
      if (
        (event.event === 'tools.settled' && Array.isArray(args.tools)) ||
        typeof args.toolsHash === 'string' ||
        typeof args.taskId === 'string'
      ) {
        const nextArgs: Record<string, unknown> = { ...args };
        if (event.event === 'tools.settled' && Array.isArray(args.tools)) {
          nextArgs['tools'] = args.tools.map((tool) => tool.name);
        }
        if (typeof args.toolsHash === 'string') nextArgs['toolsHash'] = '<tools-hash>';
        if (typeof args.taskId === 'string') nextArgs['taskId'] = '<taskId>';
        stableEvent = { ...event, args: nextArgs };
      }
    }
    return normalizeValue(stableEvent, labels);
  });
  (normalized as unknown as Record<symbol, true>)[IS_EVENT_ARRAY] = true;
  return normalized;
}

interface SnapshotLabels {
  readonly uuidLabels: Map<string, string>;
  readonly msgLabels: Map<string, string>;
  readonly interactionLabels: Map<string, string>;
}

export function createEventSnapshotter() {
  const labels: SnapshotLabels = {
    uuidLabels: new Map<string, string>(),
    msgLabels: new Map<string, string>(),
    interactionLabels: new Map<string, string>(),
  };

  return (events: readonly EventSnapshotEntry[]): EventSnapshot => eventSnapshot(events, labels);
}

export interface ModelInputSnapshot {
  readonly [IS_MODEL_INPUT_SNAPSHOT]: true;
  readonly input: RequestView;
  readonly previous: RequestView | undefined;
}

export interface ModelInputsSnapshot {
  readonly [IS_MODEL_INPUTS_SNAPSHOT]: true;
  readonly inputs: readonly RequestView[];
  readonly previous: RequestView | undefined;
}

const assertedModelRequests = new WeakMap<FakeModel, number>();

export function lastModelInput(model: FakeModel): ModelInputSnapshot {
  const views = model.requests().map((request) => request.view);
  const asserted = assertedModelRequests.get(model) ?? 0;
  const pendingCount = views.length - asserted;
  if (pendingCount === 0) {
    throw new Error('No unasserted model request. Call lastModelInput(model) after the model received a request.');
  }
  if (pendingCount > 1) {
    throw new Error(
      `Expected one unasserted model request, but ${String(pendingCount)} were received. ` +
        'Call lastModelInput(model) after each request, or modelInputs(model) for several.',
    );
  }
  assertedModelRequests.set(model, views.length);
  return { [IS_MODEL_INPUT_SNAPSHOT]: true, input: views.at(-1)!, previous: views.at(-2) };
}

export function modelInputs(model: FakeModel): ModelInputsSnapshot {
  const views = model.requests().map((request) => request.view);
  const asserted = assertedModelRequests.get(model) ?? 0;
  if (views.length === asserted) {
    throw new Error('No unasserted model requests. Call modelInputs(model) after the model received requests.');
  }
  assertedModelRequests.set(model, views.length);
  return { [IS_MODEL_INPUTS_SNAPSHOT]: true, inputs: views.slice(asserted), previous: views[asserted - 1] };
}

function firstDifference(
  previous: readonly unknown[],
  next: readonly unknown[],
  length: number,
): number | undefined {
  for (let index = 0; index < length; index += 1) {
    if (!isDeepEqual(previous[index], next[index])) return index;
  }
  return undefined;
}

function stringifyCompact(obj: unknown) {
  return JSON.stringify(obj, null, 1).replaceAll(/\n\s*/g, ' ').trim();
}

function hasSnapshotSymbol(val: unknown, symbol: symbol): boolean {
  return (
    val !== null && typeof val === 'object' && Boolean((val as Record<symbol, unknown>)[symbol])
  );
}

expect.addSnapshotSerializer({
  test(val) {
    return hasSnapshotSymbol(val, IS_EVENT_ARRAY);
  },
  serialize(val) {
    const events = val as Array<Record<string, unknown>>;
    if (events.length === 0) return '[]';

    const maxEventLength = Math.max(...events.map((event) => String(event['event']).length), 0) + 2;
    return events
      .map((v) => {
        const prefix = v['type'] === '[rpc]' ? '[emit]' : '[wire]';
        const event = String(v['event']);
        return `${prefix} ${event.padEnd(maxEventLength, ' ')} ${stringifyCompact(maskTokenCounts(v['args'], tokenCountKeysOf(event)))}`;
      })
      .join('\n');
  },
});

const TOKEN_COUNT_KEYS: ReadonlySet<string> = new Set([
  'inputOther',
  'output',
  'inputCacheRead',
  'inputCacheCreation',
  'cached_tokens',
  'prompt_tokens',
  'completion_tokens',
  'total_tokens',
  'contextTokens',
]);

const TOKEN_COUNTING_KEYS: ReadonlySet<string> = new Set([...TOKEN_COUNT_KEYS, 'tokens']);

function tokenCountKeysOf(event: string): ReadonlySet<string> {
  return event.startsWith('token_counting.') ? TOKEN_COUNTING_KEYS : TOKEN_COUNT_KEYS;
}

function maskTokenCounts(value: unknown, keys: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => maskTokenCounts(item, keys));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      keys.has(key) && typeof nested === 'number' ? '<tokens>' : maskTokenCounts(nested, keys),
    ]),
  );
}

expect.addSnapshotSerializer({
  test(val) {
    return hasSnapshotSymbol(val, IS_MODEL_INPUT_SNAPSHOT);
  },
  serialize(val) {
    const snapshot = val as ModelInputSnapshot;
    return formatModelInput(snapshot.input, snapshot.previous);
  },
});

expect.addSnapshotSerializer({
  test(val) {
    return hasSnapshotSymbol(val, IS_MODEL_INPUTS_SNAPSHOT);
  },
  serialize(val) {
    const snapshot = val as ModelInputsSnapshot;
    let previous = snapshot.previous;
    return snapshot.inputs
      .map((input, index) => {
        const formatted = formatModelInput(input, previous);
        previous = input;
        return `call ${String(index + 1)}:\n${indentLines(formatted)}`;
      })
      .join('\n\n');
  },
});

function formatModelInput(input: RequestView, previous: RequestView | undefined): string {
  const lines: string[] = [];

  if (previous === undefined || previous.system !== input.system) {
    lines.push(`system: ${formatSystemPrompt(input.system)}`);
  }

  if (previous === undefined || !isDeepEqual(previous.tools, input.tools)) {
    lines.push(`tools: ${input.tools.length === 0 ? '[]' : input.tools.map((tool) => tool.name).join(', ')}`);
  }

  lines.push('messages:');

  const conversation = conversationOf(input);
  const earlier = previous === undefined ? undefined : conversationOf(previous);
  if (earlier !== undefined && firstDifference(earlier, conversation, earlier.length) === undefined) {
    const added = conversation.slice(earlier.length);
    lines.push('  <last>');
    if (added.length > 0) lines.push(...formatViewMessages(added));
    return lines.join('\n');
  }

  lines.push(...formatViewMessages(conversation));
  return lines.join('\n');
}

function conversationOf(view: RequestView): readonly ViewMessage[] {
  const first = view.messages.findIndex((message) => message.role !== 'system');
  return first === -1 ? [] : view.messages.slice(first);
}

function formatViewMessages(messages: readonly ViewMessage[]): string[] {
  if (messages.length === 0) return ['  []'];

  return messages.map((message) => {
    const role = message.role === 'tool' ? `tool[${message.callId ?? ''}]` : message.role;
    const parts = [formatViewContent(message)];
    if (message.calls.length > 0) {
      parts.push(`calls ${message.calls.map((call) => `${call.id}:${call.name} ${formatToolCallArguments(call.arguments)}`).join(', ')}`);
    }
    return `  ${role}: ${parts.join('  ')}`;
  });
}

function formatViewContent(message: ViewMessage): string {
  const items = [
    ...(message.reasoning === undefined || message.reasoning === '' ? [] : [`think ${JSON.stringify(message.reasoning)}`]),
    ...message.parts.map((part) => (part.type === 'text' ? `text ${formatText(part.text)}` : stringifyCompact(part))),
  ];
  return items.length === 0 ? '[]' : items.join(' + ');
}

function indentLines(text: string): string {
  return text
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
}

function formatSystemPrompt(systemPrompt: string): string {
  if (systemPrompt === DEFAULT_TEST_SYSTEM_PROMPT) return '<system-prompt>';
  return JSON.stringify(systemPrompt);
}

function formatText(text: string): string {
  if (isAutoModeEnterReminder(text)) {
    return '<auto-mode-enter-reminder>';
  }
  if (isAutoModeExitReminder(text)) {
    return '<auto-mode-exit-reminder>';
  }
  if (isPlanModeReminder(text)) {
    return '<plan-mode-reminder>';
  }
  if (isDateReminder(text)) {
    return '<date-reminder>';
  }
  if (text.includes('You are about to run out of context.')) {
    return '<compaction-instruction>';
  }
  return JSON.stringify(normalizeWallTime(text));
}

function formatToolCallArguments(args: string | null): string {
  if (args === null) return 'null';

  try {
    return stringifyCompact(JSON.parse(args));
  } catch {
    return JSON.stringify(args);
  }
}

function isDeepEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function normalizeValue(value: unknown, labels: SnapshotLabels): unknown {
  if (typeof value === 'string') {
    if (isAutoModeEnterReminder(value)) return '<auto-mode-enter-reminder>';
    if (isAutoModeExitReminder(value)) return '<auto-mode-exit-reminder>';
    if (isPlanModeReminder(value)) return '<plan-mode-reminder>';
    if (isDateReminder(value)) return '<date-reminder>';
    const interactionKind = interactionIdKind(value);
    if (interactionKind !== undefined) {
      return labelFor(value, labels.interactionLabels, interactionKind);
    }
    if (isUuid(value)) return labelFor(value, labels.uuidLabels, 'uuid');
    if (isMessageId(value)) return labelFor(value, labels.msgLabels, 'msg');
    return normalizeWallTime(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => normalizeValue(item, labels));
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !isVolatileDurationKey(key))
        .map(([key, nested]) => [key, normalizeObjectField(key, nested, labels)]),
    );
  }

  return value;
}

function normalizeObjectField(key: string, value: unknown, labels: SnapshotLabels): unknown {
  if (
    (key === 'time' || key === 'created_at' || key === 'since' || key === 'at' || key === 'startedAt') &&
    typeof value === 'number'
  ) {
    return '<time>';
  }
  if ((key === 'finishedAt' || key === 'abortedAt' || key === 'steeredAt' || key === 'createdAt') && typeof value === 'string') return '<time>';
  if (key === 'protocol_version' && value === WIRE_PROTOCOL_VERSION) {
    return '<protocol-version>';
  }
  if (key === 'cwd' && typeof value === 'string') return '<cwd>';
  if (key === 'localDate' && typeof value === 'string') return '<date>';
  if (key === 'timeZone' && typeof value === 'string') return '<time-zone>';
  return normalizeValue(value, labels);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function interactionIdKind(value: string): string | undefined {
  const match = /^(approval|question|user_tool)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(
    value,
  );
  return match?.[1];
}

function isMessageId(value: string): boolean {
  return /^msg_[0-9A-Z]{26}$/.test(value);
}

function labelFor(value: string, labels: Map<string, string>, kind: string): string {
  let label = labels.get(value);
  if (label === undefined) {
    label = `<${kind}-${String(labels.size + 1)}>`;
    labels.set(value, label);
  }
  return label;
}

function normalizeWallTime(value: string): string {
  return value.replaceAll(/Wall time: \d+\.\d{3} seconds/g, 'Wall time: <duration> seconds');
}

function isVolatileDurationKey(key: string): boolean {
  return (
    key === 'llmFirstTokenLatencyMs' ||
    key === 'llmStreamDurationMs' ||
    key === 'llmRequestBuildMs' ||
    key === 'llmServerFirstTokenMs' ||
    key === 'llmServerDecodeMs' ||
    key === 'llmClientConsumeMs' ||
    key === 'llmClientBlockedMs' ||
    key === 'firstTokenLatencyMs' ||
    key === 'streamDurationMs' ||
    key === 'requestBuildMs' ||
    key === 'serverFirstTokenMs' ||
    key === 'serverDecodeMs' ||
    key === 'clientConsumeMs' ||
    key === 'clientBlockedMs' ||
    key === 'delayMs' ||
    key === 'durationMs'
  );
}

function isPlanModeReminder(value: string): boolean {
  return (
    value.includes('Plan mode is active') &&
    value.includes('You MUST NOT make any edits') &&
    value.includes('Plan file:')
  );
}

function isAutoModeEnterReminder(value: string): boolean {
  return value.includes('Auto permission mode is active.');
}

function isAutoModeExitReminder(value: string): boolean {
  return value.includes('Auto permission mode is no longer active.');
}

function isDateReminder(value: string): boolean {
  return (
    value.includes('The current date is restated in a reminder whenever it changes') ||
    value.includes('Rely on this reminder over any earlier date statement')
  );
}
