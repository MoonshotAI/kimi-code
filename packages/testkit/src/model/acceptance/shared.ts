import type { SentReplies } from '#/model/acceptance/sent';
import { asRecord } from '#/model/protocols/json';

export type ChatDialect = 'kimi' | 'openai';

export interface AcceptanceInput {
  readonly body: unknown;
  readonly dialect: ChatDialect;
  readonly model: string | undefined;
  readonly sent: SentReplies;
}

export function nameProblem(where: string, name: unknown, pattern: RegExp, provider: string): string | undefined {
  if (typeof name === 'string' && pattern.test(name)) return undefined;
  return `${where} has the name ${JSON.stringify(name)}, which ${provider} rejects: tool names must match ${pattern.source}`;
}

export function objectRootProblem(where: string, schema: unknown, provider: string): string | undefined {
  if (asRecord(schema)['type'] === 'object') return undefined;
  return `${where} has a parameter schema whose root is not { "type": "object" }, which ${provider} rejects: got ${preview(schema)}`;
}

export function preview(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}
