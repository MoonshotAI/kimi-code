import { asArray, asRecord, optionalString } from '#/model/protocols/json';
import type { ModelRequest, ProtocolName } from '#/model/types';

export interface RequestCost {
  readonly lane: string;
  readonly bytes: number;
  readonly systemBytes: number;
  readonly toolCount: number;
  readonly toolBytes: number;
  readonly messageCount: number;
  readonly messageBytes: number;
}

interface RequestSections {
  readonly system: readonly unknown[];
  readonly tools: readonly unknown[];
  readonly messages: readonly unknown[];
}

const SYSTEM_ROLES = new Set(['system', 'developer']);

export function requestCost(request: ModelRequest): RequestCost {
  const { system, tools, messages } = sectionsOf(request.protocol, request.body);
  return {
    lane: request.lane,
    bytes: Buffer.byteLength(request.rawBody, 'utf8'),
    systemBytes: bytesOf(system),
    toolCount: tools.length,
    toolBytes: bytesOf(tools),
    messageCount: messages.length,
    messageBytes: bytesOf(messages),
  };
}

function sectionsOf(protocol: ProtocolName, body: unknown): RequestSections {
  const record = asRecord(body);
  switch (protocol) {
    case 'anthropic':
      return { system: present(record['system']), tools: asArray(record['tools']), messages: asArray(record['messages']) };
    case 'openai': {
      const all = asArray(record['messages']);
      return { system: all.filter(isSystemMessage), tools: asArray(record['tools']), messages: all.filter((message) => !isSystemMessage(message)) };
    }
    case 'openai-responses': {
      const input = typeof record['input'] === 'string' ? [record['input']] : asArray(record['input']);
      const instructions = optionalString(record['instructions']);
      return {
        system: [...(instructions === undefined || instructions === '' ? [] : [instructions]), ...input.filter(isSystemMessage)],
        tools: asArray(record['tools']),
        messages: input.filter((item) => !isSystemMessage(item)),
      };
    }
    case 'google':
      return {
        system: present(record['systemInstruction']),
        tools: asArray(record['tools']).flatMap((tool) => asArray(asRecord(tool)['functionDeclarations'])),
        messages: asArray(record['contents']),
      };
  }
}

function present(value: unknown): readonly unknown[] {
  if (value === undefined || value === null || value === '') return [];
  return Array.isArray(value) ? value : [value];
}

function isSystemMessage(value: unknown): boolean {
  const role = asRecord(value)['role'];
  return typeof role === 'string' && SYSTEM_ROLES.has(role);
}

function bytesOf(values: readonly unknown[]): number {
  return values.reduce<number>((total, value) => total + Buffer.byteLength(JSON.stringify(value), 'utf8'), 0);
}
