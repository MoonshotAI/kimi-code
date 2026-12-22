import { sameJson, type ThinkingBlock } from '#/model/acceptance/sent';
import { nameProblem, objectRootProblem, preview, rejection, rootUnionOf, type AcceptanceInput, type Rejection } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const TOOL_NAME = /^[a-zA-Z0-9_-]{1,128}$/;
const TOOL_USE_ID = /^[a-zA-Z0-9_-]+$/;
const CLAUDE_MODEL = /claude/i;
const MAX_CACHE_BREAKPOINTS = 4;

type Json = Record<string, unknown>;

export function anthropicRejections(input: AcceptanceInput): Rejection[] {
  const record = asRecord(input.body);
  const messages = asArray(record['messages']).map(asRecord);
  const latest = messages.findLastIndex((message) => message['role'] === 'assistant');
  return [
    ...toolProblems(record),
    ...messages.flatMap((message, index) => [
      ...blocksOf(message).flatMap((block, blockIndex) => blockProblems(message, block, index, blockIndex, input)),
      ...(index === latest ? runProblems(message, index, input) : []),
    ]),
    ...cacheProblems(record, messages),
  ];
}

function toolProblems(record: Json): Rejection[] {
  return asArray(record['tools']).flatMap((raw, index) => {
    const tool = asRecord(raw);
    if (tool['type'] !== undefined && tool['type'] !== 'custom') return [];
    const where = `tools[${index}]`;
    const named = `${where} ${JSON.stringify(tool['name'])}`;
    const union = rootUnionOf(tool['input_schema']);
    return [
      nameProblem(where, tool['name'], TOOL_NAME, 'Anthropic'),
      objectRootProblem(named, tool['input_schema'], 'Anthropic'),
      union === undefined
        ? undefined
        : rejection(`${named} has ${union} at the root of its input_schema, which Anthropic rejects`, `tools.${index}.custom.input_schema: input_schema does not support oneOf, allOf, or anyOf at the top level`),
    ].filter((problem) => problem !== undefined);
  });
}

function blockProblems(message: Json, block: Json, index: number, blockIndex: number, input: AcceptanceInput): Rejection[] {
  const at = `messages[${index}] (${String(message['role'])}) content[${blockIndex}]`;
  const path = `messages.${index}.content.${blockIndex}`;
  switch (block['type']) {
    case 'text':
      if (typeof block['text'] === 'string' && block['text'].trim() !== '') return [];
      return [rejection(`${at} is a text block without non-whitespace text, which Anthropic rejects`, 'messages: text content blocks must contain non-whitespace text')];
    case 'thinking':
    case 'redacted_thinking':
      return thinkingProblems(message, block, at, path, input);
    case 'tool_use':
      return [
        ...(idMatches(block['id']) ? [] : [idProblem(`${at} has tool_use id`, `${path}.tool_use.id`, block['id'])]),
        ...(isObject(block['input']) ? [] : [rejection(`${at} has a tool_use input that is not an object, which Anthropic rejects: got ${preview(block['input'])}`, `${path}.tool_use.input: Input should be an object`)]),
      ];
    case 'tool_result':
      return idMatches(block['tool_use_id']) ? [] : [idProblem(`${at} has tool_use_id`, `${path}.tool_result.tool_use_id`, block['tool_use_id'])];
    default:
      return [];
  }
}

function thinkingProblems(message: Json, block: Json, at: string, path: string, input: AcceptanceInput): Rejection[] {
  const type = String(block['type']);
  if (message['role'] !== 'assistant') {
    return [rejection(`${at} is a ${type} block outside an assistant message, which Anthropic rejects`, `${path.replace(/\.\d+$/, '')}: thinking blocks may only be in \`assistant\` messages`)];
  }
  const problems: Rejection[] = [];
  if (typeof block['cache_control'] === 'object' && block['cache_control'] !== null) {
    problems.push(rejection(`${at} sets cache_control on a ${type} block, which Anthropic rejects`, `${path}.${type}.cache_control: Extra inputs are not permitted`));
  }
  if (type !== 'thinking') return problems;
  const signature = block['signature'];
  if (signature === undefined && CLAUDE_MODEL.test(input.model ?? '')) {
    problems.push(rejection(`${at} is a thinking block without a signature, which Anthropic rejects`, `${path}.thinking.signature: Field required`));
  }
  const issued = input.sent.thinkingSignedWith(signature, input.model);
  const invalid = `${path}: Invalid \`signature\` in \`thinking\` block`;
  if (issued !== undefined && issued !== block['thinking']) {
    problems.push(rejection(`${at} changes the text of a thinking block the model returned, which Anthropic rejects: thinking blocks must be passed back unmodified`, invalid));
  }
  if (issued === undefined && input.sent.redactedAs(signature, input.model)) {
    problems.push(rejection(`${at} sends the data of a redacted_thinking block the model returned as the signature of a thinking block, which Anthropic rejects`, invalid));
  }
  return problems;
}

function runProblems(message: Json, index: number, input: AcceptanceInput): Rejection[] {
  const blocks = blocksOf(message);
  const sentBack = blocks.flatMap(thinkingBlockOf);
  if (sentBack.length === 0) return [];
  const issued = input.sent.thinkingRunOf(blocks, input.model);
  if (issued === undefined || sameJson(sentBack.map(withoutText), issued.map(withoutText))) return [];
  const at = blocks.findIndex((block) => thinkingBlockOf(block).length > 0);
  return [
    rejection(
      `messages[${index}] (assistant) sends back ${describeRun(sentBack)} where the model returned ${describeRun(issued)}, which Anthropic rejects: the thinking blocks of the latest assistant message must all come back in their order, or none of them`,
      `messages.${index}.content.${at}: \`thinking\` or \`redacted_thinking\` blocks in the latest assistant message cannot be modified. These blocks must remain as they were in the original response.`,
    ),
  ];
}

function thinkingBlockOf(block: Json): ThinkingBlock[] {
  if (block['type'] === 'thinking' && typeof block['signature'] === 'string') return [{ type: 'thinking', thinking: String(block['thinking']), signature: block['signature'] }];
  if (block['type'] === 'redacted_thinking') return [{ type: 'redacted_thinking', data: String(block['data']) }];
  return [];
}

function withoutText(block: ThinkingBlock): unknown {
  return block.type === 'thinking' ? { type: block.type, signature: block.signature } : block;
}

function describeRun(run: readonly ThinkingBlock[]): string {
  return run.length === 0 ? 'no thinking blocks' : run.map((block) => `${block.type} ${preview(block.type === 'thinking' ? block.signature : block.data)}`).join(', ');
}

function cacheProblems(record: Json, messages: readonly Json[]): Rejection[] {
  const blocks = [...asArray(record['system']), ...asArray(record['tools']), ...messages.flatMap(blocksOf)];
  const count = blocks.filter((block) => typeof asRecord(block)['cache_control'] === 'object' && asRecord(block)['cache_control'] !== null).length;
  if (count <= MAX_CACHE_BREAKPOINTS) return [];
  return [
    rejection(
      `the request sets cache_control on ${count} blocks, which Anthropic rejects: at most ${MAX_CACHE_BREAKPOINTS} cache breakpoints are allowed`,
      `A maximum of ${MAX_CACHE_BREAKPOINTS} blocks with cache_control may be provided. Found ${count}.`,
    ),
  ];
}

function blocksOf(message: Json): Json[] {
  return asArray(message['content']).map(asRecord);
}

function idProblem(what: string, path: string, id: unknown): Rejection {
  return rejection(`${what} ${JSON.stringify(id)}, which Anthropic rejects: it must match ${TOOL_USE_ID.source}`, `${path}: String should match pattern '${TOOL_USE_ID.source}'`);
}

function idMatches(id: unknown): boolean {
  return typeof id === 'string' && TOOL_USE_ID.test(id);
}

function isObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
