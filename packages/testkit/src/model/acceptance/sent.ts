import type { ReplyStep, ToolCallSpec } from '#/model/types';

interface Returned<T> {
  readonly model: string | undefined;
  readonly value: T;
}

export class SentReplies {
  private readonly calls = new Map<string, Returned<ToolCallSpec>>();
  private readonly thinking = new Map<string, Returned<string>>();

  record(model: string | undefined, step: ReplyStep, callId: (callIndex: number, call: ToolCallSpec) => string): void {
    let callIndex = 0;
    for (const part of step.parts) {
      if (part.type === 'think' && part.signature !== undefined) this.thinking.set(part.signature, { model, value: part.text });
      if (part.type !== 'call') continue;
      this.calls.set(callId(callIndex, part.call), { model, value: part.call });
      callIndex += 1;
    }
  }

  call(id: unknown, model: string | undefined): ToolCallSpec | undefined {
    return typeof id === 'string' ? sameModel(this.calls.get(id), model) : undefined;
  }

  thinkingSignedWith(signature: unknown, model: string | undefined): string | undefined {
    return typeof signature === 'string' ? sameModel(this.thinking.get(signature), model) : undefined;
  }
}

function sameModel<T>(returned: Returned<T> | undefined, model: string | undefined): T | undefined {
  return returned !== undefined && returned.model === model ? returned.value : undefined;
}

export function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).toSorted(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, sorted(child)]));
}
