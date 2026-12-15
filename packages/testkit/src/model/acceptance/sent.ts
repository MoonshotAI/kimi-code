import type { ReplyStep, ToolCallSpec } from '#/model/types';

export class SentReplies {
  private readonly calls = new ReturnedValues<ToolCallSpec>();
  private readonly thinking = new ReturnedValues<string>();

  record(model: string | undefined, step: ReplyStep, callId: (callIndex: number, call: ToolCallSpec) => string): void {
    let callIndex = 0;
    for (const part of step.parts) {
      if (part.type === 'think' && part.signature !== undefined) this.thinking.set(model, part.signature, part.text);
      if (part.type !== 'call') continue;
      this.calls.set(model, callId(callIndex, part.call), part.call);
      callIndex += 1;
    }
  }

  call(id: unknown, model: string | undefined): ToolCallSpec | undefined {
    return this.calls.get(model, id);
  }

  thinkingSignedWith(signature: unknown, model: string | undefined): string | undefined {
    return this.thinking.get(model, signature);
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
