import { nameProblem, objectRootProblem, type AcceptanceInput } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const TOOL_NAME = /^[a-zA-Z0-9_-]{1,128}$/;
const TOOL_USE_ID = /^[a-zA-Z0-9_-]+$/;
const MAX_CACHE_BREAKPOINTS = 4;

type Json = Record<string, unknown>;

export function anthropicRequestProblems(input: AcceptanceInput): string[] {
  const record = asRecord(input.body);
  const messages = asArray(record['messages']).map(asRecord);
  return [
    ...toolProblems(record),
    ...messages.flatMap((message, index) => blockProblems(message, index, input)),
    ...cacheProblems(record, messages),
  ];
}

function toolProblems(record: Json): string[] {
  return asArray(record['tools']).flatMap((raw, index) => {
    const tool = asRecord(raw);
    if (tool['type'] !== undefined && tool['type'] !== 'custom') return [];
    const where = `tools[${index}]`;
    return [
      nameProblem(where, tool['name'], TOOL_NAME, 'Anthropic'),
      objectRootProblem(`${where} ${JSON.stringify(tool['name'])}`, tool['input_schema'], 'Anthropic'),
    ].filter((problem) => problem !== undefined);
  });
}

function blockProblems(message: Json, index: number, input: AcceptanceInput): string[] {
  const problems: string[] = [];
  const where = `messages[${index}] (${String(message['role'])})`;
  blocksOf(message).forEach((block, blockIndex) => {
    const at = `${where} content[${blockIndex}]`;
    if (block['type'] === 'text' && (typeof block['text'] !== 'string' || block['text'].trim() === '')) {
      problems.push(`${at} is a text block without non-whitespace text, which Anthropic rejects`);
    }
    const issued = block['type'] === 'thinking' ? input.sent.thinkingSignedWith(block['signature'], input.model) : undefined;
    if (issued !== undefined && issued !== block['thinking']) {
      problems.push(`${at} changes the text of a thinking block the model returned, which Anthropic rejects: thinking blocks must be passed back unmodified`);
    }
    if (block['type'] === 'tool_use' && !idMatches(block['id'])) {
      problems.push(`${at} has tool_use id ${JSON.stringify(block['id'])}, which Anthropic rejects: it must match ${TOOL_USE_ID.source}`);
    }
    if (block['type'] === 'tool_result' && !idMatches(block['tool_use_id'])) {
      problems.push(`${at} has tool_use_id ${JSON.stringify(block['tool_use_id'])}, which Anthropic rejects: it must match ${TOOL_USE_ID.source}`);
    }
  });
  return problems;
}

function cacheProblems(record: Json, messages: readonly Json[]): string[] {
  const blocks = [...asArray(record['system']), ...asArray(record['tools']), ...messages.flatMap(blocksOf)];
  const count = blocks.filter((block) => typeof asRecord(block)['cache_control'] === 'object' && asRecord(block)['cache_control'] !== null).length;
  if (count <= MAX_CACHE_BREAKPOINTS) return [];
  return [`the request sets cache_control on ${count} blocks, which Anthropic rejects: at most ${MAX_CACHE_BREAKPOINTS} cache breakpoints are allowed`];
}

function blocksOf(message: Json): Json[] {
  return asArray(message['content']).map(asRecord);
}

function idMatches(id: unknown): boolean {
  return typeof id === 'string' && TOOL_USE_ID.test(id);
}
