import type { StoredFileOf } from '#/model/acceptance/media';
import type { SentReplies } from '#/model/acceptance/sent';
import { asRecord } from '#/model/protocols/json';

export type ChatDialect = 'kimi' | 'openai';

export interface Rejection {
  readonly problem: string;
  /** What the service answers. Without it the request is answered as usual, and only `verify()` fails. */
  readonly message?: string;
  readonly status?: number;
}

export function rejection(problem: string, message = problem, status = 400): Rejection {
  return { problem, message, status };
}

export function misuse(problem: string): Rejection {
  return { problem };
}

export interface AcceptanceInput {
  readonly body: unknown;
  readonly dialect: ChatDialect;
  readonly model: string | undefined;
  readonly sent: SentReplies;
  readonly fileOf?: StoredFileOf;
  readonly checkFileReferences?: boolean;
}

export function nameProblem(where: string, name: unknown, pattern: RegExp, provider: string): Rejection | undefined {
  if (typeof name === 'string' && pattern.test(name)) return undefined;
  return rejection(`${where} has the name ${JSON.stringify(name)}, which ${provider} rejects: tool names must match ${pattern.source}`);
}

export function objectRootProblem(where: string, schema: unknown, provider: string): Rejection | undefined {
  if (asRecord(schema)['type'] === 'object') return undefined;
  return rejection(`${where} has a parameter schema whose root is not { "type": "object" }, which ${provider} rejects: got ${preview(schema)}`);
}

export function preview(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

const UNIONS = ['oneOf', 'allOf', 'anyOf'] as const;

export function rootUnionOf(schema: unknown): string | undefined {
  const root = asRecord(schema);
  return UNIONS.find((key) => root[key] !== undefined);
}
