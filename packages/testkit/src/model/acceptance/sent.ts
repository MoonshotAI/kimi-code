import { asRecord, optionalString } from '#/model/protocols/json';
import type { ProtocolName, ReplyStep, ToolCallSpec } from '#/model/types';

export type ThinkingBlock =
  | { readonly type: 'thinking'; readonly thinking: string; readonly signature: string }
  | { readonly type: 'redacted_thinking'; readonly data: string };

export interface ReturnedTurn {
  readonly run: readonly ThinkingBlock[];
  readonly order: readonly string[];
}

export interface Conversation {
  readonly before: string;
  readonly thinking: string | undefined;
}

type Block = Readonly<Record<string, unknown>>;

function thoughtSignature(call: ToolCallSpec): string | undefined {
  const google = asRecord(asRecord(call.extensions?.['extra_content'])['google']);
  const provider = asRecord(call.extensions?.['provider_specific_fields']);
  return optionalString(call.extras?.['thought_signature_b64']) || optionalString(google['thought_signature']) || optionalString(provider['thought_signature']) || undefined;
}

export class SentReplies {
  private readonly calls = new ReturnedValues<ToolCallSpec>();
  private readonly unsignedCalls = new Set<string>();
  private readonly callGroups = new ReturnedValues<readonly string[]>();
  private readonly thinking = new ReturnedValues<string>();
  private readonly redacted = new ReturnedValues<true>();
  private readonly reasoning = new ReturnedValues<string>();
  private readonly turns = new ReturnedValues<ReturnedTurn>();
  private readonly conversations = new ReturnedValues<Conversation>();

  record(protocol: ProtocolName, model: string | undefined, step: ReplyStep, callId: (callIndex: number, call: ToolCallSpec) => string, conversation?: Conversation): void {
    let callIndex = 0;
    const run: ThinkingBlock[] = [];
    const order: string[] = [];
    const callIds: string[] = [];
    const reasoning = step.parts.flatMap((part) => (part.type === 'think' ? [part.text] : [])).join('');
    for (const part of step.parts) {
      if (part.type === 'think' && part.signature !== undefined) {
        this.thinking.set(model, part.signature, part.text);
        run.push({ type: 'thinking', thinking: part.text, signature: part.signature });
        order.push(`thinking ${part.signature}`);
      }
      if (part.type === 'redacted_think') {
        this.redacted.set(model, part.data, true);
        run.push({ type: 'redacted_thinking', data: part.data });
        order.push(`redacted ${part.data}`);
      }
      if (part.type !== 'call') continue;
      const id = callId(callIndex, part.call);
      const sent = protocol === 'openai' ? part.call : { ...part.call, extensions: undefined };
      this.calls.set(model, id, sent);
      if (thoughtSignature(sent) === undefined) this.unsignedCalls.add(keyOf(model, id));
      this.reasoning.set(model, id, reasoning);
      callIds.push(id);
      order.push(`call ${id}`);
      callIndex += 1;
    }
    for (const id of callIds) this.callGroups.set(model, id, callIds);
    for (const anchor of order) this.turns.set(model, anchor, { run, order });
    if (conversation === undefined) return;
    let previous = conversation.thinking;
    for (const anchor of order) {
      if (anchor.startsWith('call ')) continue;
      this.conversations.set(model, anchor, { before: conversation.before, thinking: previous });
      previous = anchor;
    }
  }

  call(id: unknown, model: string | undefined): ToolCallSpec | undefined {
    return this.calls.get(model, id);
  }

  signatureForCall(id: unknown, model: string | undefined): { required: boolean; value?: string } {
    if (typeof id === 'string' && this.unsignedCalls.has(keyOf(model, id))) return { required: false };
    const call = this.call(id, model);
    return { required: true, value: call === undefined ? undefined : thoughtSignature(call) };
  }

  callsReturnedWith(id: unknown, model: string | undefined): readonly string[] {
    return this.callGroups.get(model, id) ?? [];
  }

  reasoningBefore(callId: unknown, model: string | undefined): string | undefined {
    return this.reasoning.get(model, callId);
  }

  thinkingSignedWith(signature: unknown, model: string | undefined): string | undefined {
    return this.thinking.get(model, signature);
  }

  redactedAs(data: unknown, model: string | undefined): boolean {
    return this.redacted.get(model, data) === true;
  }

  turnOf(blocks: readonly Block[], model: string | undefined): ReturnedTurn | undefined {
    for (const block of blocks) {
      const turn = this.turns.get(model, anchorOf(block));
      if (turn !== undefined) return turn;
    }
    return undefined;
  }

  conversationOf(block: Block, model: string | undefined): Conversation | undefined {
    return this.conversations.get(model, anchorOf(block));
  }
}

export function anchorOf(block: Block): string | undefined {
  switch (block['type']) {
    case 'thinking':
      return `thinking ${String(block['signature'])}`;
    case 'redacted_thinking':
      return `redacted ${String(block['data'])}`;
    case 'tool_use':
      return `call ${String(block['id'])}`;
    default:
      return undefined;
  }
}

class ReturnedValues<T> {
  private readonly values = new Map<string, T | undefined>();

  set(model: string | undefined, key: string, value: T): void {
    const slot = keyOf(model, key);
    this.values.set(slot, this.values.has(slot) && !sameJson(this.values.get(slot), value) ? undefined : value);
  }

  get(model: string | undefined, key: unknown): T | undefined {
    return typeof key === 'string' ? this.values.get(keyOf(model, key)) : undefined;
  }
}

function keyOf(model: string | undefined, key: string): string {
  return JSON.stringify([model ?? null, key]);
}

export function sameJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sorted(value));
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).toSorted(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, sorted(child)]));
}
