import type { ReplyStep, ToolCallSpec } from '#/model/types';

export type ThinkingBlock =
  | { readonly type: 'thinking'; readonly thinking: string; readonly signature: string }
  | { readonly type: 'redacted_thinking'; readonly data: string };

export class SentReplies {
  private readonly calls = new ReturnedValues<ToolCallSpec>();
  private readonly thinking = new ReturnedValues<string>();
  private readonly redacted = new ReturnedValues<true>();
  private readonly reasoned = new ReturnedValues<boolean>();
  private readonly runs = new ReturnedValues<readonly ThinkingBlock[]>();

  record(model: string | undefined, step: ReplyStep, callId: (callIndex: number, call: ToolCallSpec) => string): void {
    let callIndex = 0;
    const run: ThinkingBlock[] = [];
    const anchors: string[] = [];
    const reasoned = step.parts.some((part) => part.type === 'think' && part.text !== '');
    for (const part of step.parts) {
      if (part.type === 'think' && part.signature !== undefined) {
        this.thinking.set(model, part.signature, part.text);
        run.push({ type: 'thinking', thinking: part.text, signature: part.signature });
        anchors.push(`thinking ${part.signature}`);
      }
      if (part.type === 'redacted_think') {
        this.redacted.set(model, part.data, true);
        run.push({ type: 'redacted_thinking', data: part.data });
        anchors.push(`redacted ${part.data}`);
      }
      if (part.type !== 'call') continue;
      const id = callId(callIndex, part.call);
      this.calls.set(model, id, part.call);
      this.reasoned.set(model, id, reasoned);
      anchors.push(`call ${id}`);
      callIndex += 1;
    }
    for (const anchor of anchors) this.runs.set(model, anchor, run);
  }

  call(id: unknown, model: string | undefined): ToolCallSpec | undefined {
    return this.calls.get(model, id);
  }

  reasonedBefore(callId: unknown, model: string | undefined): boolean {
    return this.reasoned.get(model, callId) === true;
  }

  thinkingSignedWith(signature: unknown, model: string | undefined): string | undefined {
    return this.thinking.get(model, signature);
  }

  redactedAs(data: unknown, model: string | undefined): boolean {
    return this.redacted.get(model, data) === true;
  }

  thinkingRunOf(blocks: readonly Readonly<Record<string, unknown>>[], model: string | undefined): readonly ThinkingBlock[] | undefined {
    for (const block of blocks) {
      const anchor = anchorOf(block);
      const run = anchor === undefined ? undefined : this.runs.get(model, anchor);
      if (run !== undefined) return run;
    }
    return undefined;
  }
}

function anchorOf(block: Readonly<Record<string, unknown>>): string | undefined {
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
  return JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).toSorted(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, sorted(child)]));
}
