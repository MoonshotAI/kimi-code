import { imageTypeOf } from '#/model/acceptance/media';
import { anchorOf, canonicalJson, sameJson, type Conversation, type ThinkingBlock } from '#/model/acceptance/sent';
import { misuse, nameProblem, objectRootProblem, preview, rejection, rootUnionOf, type AcceptanceInput, type Rejection } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const TOOL_NAME = /^[a-zA-Z0-9_-]{1,128}$/;
const TOOL_USE_ID = /^[a-zA-Z0-9_-]+$/;
const CLAUDE_MODEL = /claude/i;
const MAX_CACHE_BREAKPOINTS = 4;
const WEB_URL = /^https:\/\//i;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const OUTPUT_LIMITS: readonly (readonly [model: RegExp, tokens: number])[] = [
  [/(?:fable|mythos|opus|sonnet|haiku)-5(?!\d)/i, 128_000],
  [/(?:opus-4[-.][678]|sonnet-4[-.]6)(?!\d)/i, 128_000],
  [/(?:opus|sonnet|haiku)-4[-.]5(?!\d)/i, 64_000],
];
const NO_PREFILL = /(?:fable|mythos|opus|sonnet|haiku)-5(?!\d)|(?:opus|sonnet)-4[-.][678](?!\d)|mythos-preview/i;
const ADAPTIVE_ONLY = /(?:fable|mythos|opus|sonnet|haiku)-5(?!\d)|opus-4[-.][78](?!\d)/i;
const EXTENDED_ONLY = /(?:opus|sonnet|haiku)-4[-.]5(?!\d)/i;
const ALWAYS_THINKING = /fable-5(?!\d)|mythos|(?:opus|sonnet)-5[-.][56](?!\d)/i;
const PREFIX_CHECKED = /(?:fable|mythos)-5[-.]2(?!\d)|mythos-5[-.]1(?!\d)|(?:opus|sonnet)-5[-.]6(?!\d)/i;

type Json = Record<string, unknown>;

export function anthropicRejections(input: AcceptanceInput): Rejection[] {
  const record = asRecord(input.body);
  const messages = asArray(record['messages']).map(asRecord);
  const latest = messages.findLastIndex((message) => message['role'] === 'assistant');
  const turnStart = messages.findLastIndex((message) => message['role'] === 'user' && !answersTools(message));
  return [
    ...outputLimitProblems(record, input),
    ...thinkingConfigProblems(record, input),
    ...toolProblems(record),
    ...messageProblems(messages, input),
    ...messages.flatMap((message, index) => [
      ...blocksOf(message).flatMap((block, blockIndex) => blockProblems(message, block, index, blockIndex, input)),
      ...(index === latest || index > turnStart ? runProblems(record, message, index, index > turnStart, input) : []),
    ]),
    ...prefixProblems(record, messages, input),
    ...cacheProblems(record, messages),
  ];
}

export function conversationOf(body: unknown): Conversation {
  const record = asRecord(body);
  const messages = asArray(record['messages']).map(asRecord);
  return { before: contentBefore(record, messages, messages.length), thinking: messages.flatMap(blocksOf).filter(isThinking).map(anchorOf).at(-1) };
}

function prefixProblems(record: Json, messages: readonly Json[], input: AcceptanceInput): Rejection[] {
  if (!PREFIX_CHECKED.test(input.model ?? '')) return [];
  let previous: string | undefined;
  for (const [index, message] of messages.entries()) {
    for (const [blockIndex, block] of blocksOf(message).entries()) {
      if (!isThinking(block)) continue;
      const produced = input.sent.conversationOf(block, input.model);
      const changed = produced !== undefined && produced.before !== contentBefore(record, messages, index);
      const gap = produced !== undefined && previous !== undefined && produced.thinking !== previous;
      if (changed || gap) {
        return [
          rejection(
            `messages[${index}] (assistant) content[${blockIndex}] is a ${String(block['type'])} block whose ${changed ? 'system prompt, tools or earlier messages changed' : 'preceding thinking block was left out or moved'} after ${String(input.model)} produced it, which this model rejects`,
            `messages.${index}.content.${blockIndex}: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation. Remove the block, or set \`thinking.block_binding.prefix_mismatch_behavior\` to "drop_block".`,
          ),
        ];
      }
      previous = anchorOf(block);
    }
  }
  return [];
}

function contentBefore(record: Json, messages: readonly Json[], index: number): string {
  return canonicalJson([
    contentBlocks(record['system']).map(withoutCacheControl),
    asArray(record['tools']).map(asRecord).filter((tool) => tool['defer_loading'] !== true).map(withoutCacheControl),
    messages.slice(0, index).map((message) => ({ role: message['role'], content: contentBlocks(message['content']).filter((block) => !isThinking(block)).map(withoutCacheControl) })),
  ]);
}

function contentBlocks(content: unknown): Json[] {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : asArray(content).map(asRecord);
}

function withoutCacheControl(block: Json): Json {
  const { cache_control: _marker, ...rest } = block;
  return block['type'] === 'tool_result' ? { ...rest, content: contentBlocks(rest['content']).map(withoutCacheControl) } : rest;
}

function thinkingConfigProblems(record: Json, input: AcceptanceInput): Rejection[] {
  const type = asRecord(record['thinking'])['type'];
  const model = input.model ?? '';
  const refused = (message: string): Rejection[] => [rejection(`the request sets thinking.type to ${JSON.stringify(type)}, which ${model} rejects`, message)];
  if (type === 'enabled' && ADAPTIVE_ONLY.test(model)) return refused('"thinking.type.enabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" to control thinking behavior.');
  if (type === 'adaptive' && EXTENDED_ONLY.test(model)) return refused('adaptive thinking is not supported on this model');
  if (type === 'disabled' && ALWAYS_THINKING.test(model)) return refused('"thinking.type.disabled" is not supported for this model. Use "thinking.type.adaptive" and to minimize thinking, set "output_config.effort" to "low".');
  return [];
}

function messageProblems(messages: readonly Json[], input: AcceptanceInput): Rejection[] {
  const last = messages.at(-1);
  const empty = messages.flatMap((message, index) =>
    (message['content'] === '' || (Array.isArray(message['content']) && message['content'].length === 0)) && !(message === last && message['role'] === 'assistant')
      ? [rejection(`messages[${index}] (${String(message['role'])}) has no content, which Anthropic rejects`, `messages.${index}: all messages must have non-empty content except for the optional final assistant message`)]
      : [],
  );
  if (last?.['role'] !== 'assistant' || !NO_PREFILL.test(input.model ?? '')) return empty;
  return [...empty, rejection(`the request ends with an assistant message, which ${String(input.model)} rejects`, 'This model does not support assistant message prefill. The conversation must end with a user message.')];
}

function answersTools(message: Json): boolean {
  return blocksOf(message).some((block) => block['type'] === 'tool_result');
}

function outputLimitProblems(record: Json, input: AcceptanceInput): Rejection[] {
  const requested = record['max_tokens'];
  const limit = OUTPUT_LIMITS.find(([model]) => model.test(input.model ?? ''))?.[1];
  if (typeof requested !== 'number' || limit === undefined || requested <= limit) return [];
  return [rejection(`the request asks for ${requested} output tokens, which Anthropic rejects: ${input.model} writes at most ${limit}`, `max_tokens: ${requested} > ${limit}, which is the maximum allowed number of output tokens for ${input.model}`)];
}

function toolProblems(record: Json): Rejection[] {
  const names = new Set<unknown>();
  return asArray(record['tools']).flatMap((raw, index) => {
    const tool = asRecord(raw);
    const repeated = names.has(tool['name']);
    names.add(tool['name']);
    if (tool['type'] !== undefined && tool['type'] !== 'custom') return [];
    const where = `tools[${index}]`;
    const named = `${where} ${JSON.stringify(tool['name'])}`;
    const union = rootUnionOf(tool['input_schema']);
    return [
      nameProblem(where, tool['name'], TOOL_NAME, 'Anthropic'),
      repeated ? rejection(`${named} is declared twice, which Anthropic rejects`, 'tools: Tool names must be unique.') : undefined,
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
    case 'image':
      return imageProblems(block, at, `${path}.image`, input);
    case 'tool_result':
      return [
        ...(idMatches(block['tool_use_id']) ? [] : [idProblem(`${at} has tool_use_id`, `${path}.tool_result.tool_use_id`, block['tool_use_id'])]),
        ...asArray(block['content']).map(asRecord).flatMap((nested, nestedIndex) => nestedProblems(nested, `${at}.content[${nestedIndex}]`, `${path}.tool_result.content.${nestedIndex}`, input)),
      ];
    default:
      return [];
  }
}

function nestedProblems(block: Json, at: string, path: string, input: AcceptanceInput): Rejection[] {
  if (block['type'] === 'image') return imageProblems(block, at, `${path}.image`, input);
  if (block['type'] !== 'text' || block['text'] !== '') return [];
  return [rejection(`${at} is an empty text block inside a tool result, which Anthropic rejects`, 'messages: text content blocks must be non-empty')];
}

function imageProblems(block: Json, at: string, path: string, input: AcceptanceInput): Rejection[] {
  const source = asRecord(block['source']);
  if (source['data'] === '') return [rejection(`${at} is an image without data, which Anthropic rejects`, `${path}.source.base64: image cannot be empty`)];
  if (source['type'] === 'url' && !WEB_URL.test(String(source['url']))) {
    return [rejection(`${at} has the image URL ${preview(source['url'])}, which Anthropic rejects: it only fetches HTTPS URLs`, `${path}.source.url: Only HTTPS URLs are supported.`)];
  }
  if (source['type'] !== 'base64' || !CLAUDE_MODEL.test(input.model ?? '')) return [];
  const declared = source['media_type'];
  if (!IMAGE_TYPES.includes(String(declared))) {
    return [rejection(`${at} is an image of the type ${preview(declared)}, which Anthropic rejects: it accepts JPEG, PNG, GIF and WebP`, `${path}.source.base64.media_type: Input should be 'image/jpeg', 'image/png', 'image/gif' or 'image/webp'`)];
  }
  const actual = imageTypeOf(String(source['data']));
  if (actual === undefined || actual === declared) return [];
  return [rejection(`${at} is declared as ${String(declared)} but its bytes are ${actual}, which Anthropic rejects`, `${path}.source.base64.data: Image does not match the provided media type ${String(declared)}`)];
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
  if (issued !== undefined && issued !== '' && issued !== block['thinking']) {
    problems.push(rejection(`${at} changes the text of a thinking block the model returned, which Anthropic rejects: thinking blocks must be passed back unmodified`, invalid));
  }
  if (issued === undefined && input.sent.redactedAs(signature, input.model)) {
    problems.push(rejection(`${at} sends the data of a redacted_thinking block the model returned as the signature of a thinking block, which Anthropic rejects`, invalid));
  }
  return problems;
}

function runProblems(record: Json, message: Json, index: number, inTurn: boolean, input: AcceptanceInput): Rejection[] {
  const mode = asRecord(record['thinking'])['type'];
  if (message['role'] !== 'assistant' || mode === 'disabled') return [];
  const blocks = blocksOf(message);
  const returned = input.sent.turnOf(blocks, input.model);
  if (returned === undefined) return [];
  const sentBack = blocks.flatMap(thinkingBlockOf);
  if (sentBack.length < blocks.filter(isThinking).length) return [];
  if (sentBack.length === 0) {
    if (returned.run.length === 0 || !inTurn) return [];
    const problem = `messages[${index}] (assistant) drops the thinking blocks the model returned with its tool calls while the turn is still going; Anthropic requires every thinking block of the turn in progress back`;
    return [mode === 'enabled' ? rejection(problem, `messages.${index}.content.0.type: Expected \`thinking\` or \`redacted_thinking\`, but found \`${String(blocks[0]?.['type'])}\`. When \`thinking\` is enabled, a final \`assistant\` message must start with a thinking block.`) : misuse(problem)];
  }
  const order = blocks.flatMap((block) => anchorOf(block) ?? []);
  const kept = returned.order.filter((anchor) => order.includes(anchor));
  if (sameJson(sentBack.map(withoutText), returned.run.map(withoutText)) && sameJson(order.filter((anchor) => returned.order.includes(anchor)), kept)) return [];
  const at = blocks.findIndex(isThinking);
  return [
    rejection(
      `messages[${index}] (assistant) sends back ${describeRun(sentBack)} where the model returned ${describeRun(returned.run)}, which Anthropic rejects: the thinking blocks of a turn must come back complete, in their order and before the tool calls they led to`,
      `messages.${index}.content.${at}: \`thinking\` or \`redacted_thinking\` blocks in the latest assistant message cannot be modified. These blocks must remain as they were in the original response.`,
    ),
  ];
}

function isThinking(block: Json): boolean {
  return block['type'] === 'thinking' || block['type'] === 'redacted_thinking';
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
