import { TestkitError } from '#/errors';
import { openaiRejections } from '#/model/acceptance/openai';
import { deltasOf, emissionsOf, estimateTokens, unsignedText, type Emission } from '#/model/emission';
import { KIMI_ERRORS, kimiArgumentPieces, kimiPieces, type KimiAnswerStyle } from '#/model/kimi-answers';
import {
  jsonResponse,
  SSE_HEADERS,
  sseData,
  type EncodeContext,
  type ProtocolCodec,
  type ResolvedUsage,
  type StreamEncoding,
} from '#/model/protocols/codec';
import { pickedFields, promptSegment, type PromptPrefix } from '#/model/prompt-cache';
import { asArray, asRecord, contentPartsOf, optionalString, stringOf } from '#/model/protocols/json';
import { argumentsText } from '#/model/steps';
import type { ErrorSpec, FinishSpec, ReplyStep, RequestView, ToolCallSpec, ViewCall, ViewMessage, ViewPart, ViewTool } from '#/model/types';
import { textOfParts } from '#/model/view';

export const openaiCodec: ProtocolCodec = {
  name: 'openai',
  matches: (path) => path.endsWith('/chat/completions'),
  parseRequest,
  rejections: openaiRejections,
  promptPrefix,
  encodeStream(step, context) {
    const emissions = emissionsOf(step, (callIndex, call) => context.callId(callIndex, call));
    const chunk = (delta: Record<string, unknown>, finishReason: string | null, usage?: Record<string, unknown>): string =>
      sseData({
        id: context.responseId,
        object: 'chat.completion.chunk',
        created: 0,
        model: context.model,
        ...(context.asServed === true ? { system_fingerprint: 'fp_testkit' } : {}),
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        usage: usage ?? (context.asServed === true ? null : undefined),
      });
    if (context.kimi !== undefined) return streamOfKimi(step, emissions, context, context.kimi);
    if (context.asServed === true) return streamAsServed(step, emissions, chunk, context);
    return {
      headers: SSE_HEADERS,
      segments: emissions.map((emission, unit) => ({
        unit,
        data: chunk(unit === 0 ? { role: 'assistant', ...deltaOf(emission) } : deltaOf(emission), null),
      })),
      trailer: [
        chunk(emissions.length === 0 ? { role: 'assistant' } : {}, finishReasonOf(step), usageOf(context.usage)),
        'data: [DONE]\n\n',
      ],
      usageOnly: context.usage === null ? undefined : chunk({}, null, usageOf(context.usage)),
    };
  },
  encodeStreamError(error) {
    return sseData({ error: errorBody(error) });
  },
  encodeJson(step, context) {
    const text = step.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
    const thinking = step.parts.filter((part) => part.type === 'think');
    const reasoning = thinking.map((part) => part.text).join('');
    const signed = thinking.flatMap(({ text, signature }) => signature === undefined ? [] : [{ text, signature }]);
    const calls = step.parts.flatMap((part) => (part.type === 'call' ? [part.call] : []));
    return jsonResponse(200, {
      id: context.responseId,
      object: 'chat.completion',
      created: 0,
      model: context.model,
      choices: [
        {
          index: 0,
          finish_reason: finishReasonOf(step),
          message: {
            role: 'assistant',
            content: text,
            reasoning_content: reasoning === '' ? undefined : reasoning,
            reasoning_details: signed.length === 0 ? undefined : signed.flatMap(({ text, signature }, index) => signedDetails(text, signature, index)),
            tool_calls:
              calls.length === 0
                ? undefined
                : calls.map((call, callIndex) => ({
                    id: context.callId(callIndex, call),
                    type: 'function',
                    function: { name: call.name, arguments: argumentsText(call) },
                    ...extrasOf(call),
                  })),
          },
        },
      ],
      usage: usageOf(context.usage, context.kimi === undefined ? undefined : reasoningTokensOf(step, context.usage)),
    });
  },
  encodeError(error) {
    return jsonResponse(error.status, error.body ?? { error: errorBody(error) }, error.headers);
  },
};

function streamAsServed(
  step: ReplyStep,
  emissions: readonly Emission[],
  chunk: (delta: Record<string, unknown>, finishReason: string | null) => string,
  context: EncodeContext,
): StreamEncoding {
  const opening = [': keep-alive\n\n', chunk({ role: 'assistant', content: '' }, null)];
  const usage = usageOf(context.usage);
  const usageChunk = usage === undefined ? [] : [sseData({ id: context.responseId, object: 'chat.completion.chunk', created: 0, model: context.model, system_fingerprint: 'fp_testkit', choices: [], usage })];
  return {
    headers: SSE_HEADERS,
    segments: emissions.flatMap((emission, unit) => [...(unit === 0 ? opening : []), ...splitDeltas(emission).map((delta) => chunk(delta, null))].map((data) => ({ unit, data }))),
    trailer: [...(emissions.length === 0 ? opening : []), chunk({}, finishReasonOf(step)), ...usageChunk, 'data: [DONE]\n\n'],
    usageOnly: usageChunk[0],
  };
}

type Delta = Record<string, unknown>;

function streamOfKimi(step: ReplyStep, emissions: readonly Emission[], context: EncodeContext, style: KimiAnswerStyle): StreamEncoding {
  const answer = (rest: Delta): string => sseData({ id: context.responseId, object: 'chat.completion.chunk', created: 0, model: context.model, ...rest });
  const chunk = (delta: Delta): string => answer({ choices: [{ index: 0, delta, finish_reason: null }] });
  const opening = chunk({ role: 'assistant', content: '' });
  const usage = usageOf(context.usage, reasoningTokensOf(step, context.usage));
  const usageChunk = usage === undefined ? [] : [answer({ choices: [], usage })];
  const units = emissions.filter((emission) => !isUnscripted(emission));
  const unscripted = emissions.filter(isUnscripted);
  const packed = style.packed && units.filter((emission) => emission.type === 'call-start').length > 1;
  const endOfThinking: Delta[] = style.packed ? [{ reasoning_content: '' }] : [];
  const deltas = units.map((emission, unit) => {
    const next = units[unit + 1];
    const ends = emission.type === 'think' && next !== undefined && next.type !== 'think';
    return [...kimiDeltas(emission, style, packed), ...(ends ? endOfThinking : [])];
  });
  if (packed) startWithArguments(units, deltas, step.hold?.beforeUnit);
  if (unscripted.length > 0) deltas[0]?.unshift(...unscripted.flatMap((emission) => kimiDeltas(emission, style, packed)), ...endOfThinking);
  return {
    headers: SSE_HEADERS,
    segments: deltas.flatMap((list, unit) => [...(unit === 0 ? [opening] : []), ...list.map(chunk)].map((data) => ({ unit, data }))),
    trailer: [
      ...(units.length === 0 ? [opening] : []),
      answer({ choices: [{ index: 0, delta: {}, finish_reason: finishReasonOf(step), usage }] }),
      ...usageChunk,
      'data: [DONE]\n\n',
    ],
    usageOnly: usageChunk[0],
  };
}

function isUnscripted(emission: Emission): boolean {
  return emission.type === 'think' && emission.unscripted === true;
}

function kimiDeltas(emission: Emission, style: KimiAnswerStyle, packed: boolean): Delta[] {
  if (emission.type === 'text') return kimiPieces(unsignedText(emission), style).map((content) => ({ content }));
  if (emission.type === 'think' && emission.signature === undefined) return kimiPieces(emission.text, style).map((text) => ({ reasoning_content: text }));
  if (emission.type !== 'call-arguments') return [deltaOf(emission)];
  const fragments = kimiArgumentPieces(emission.piece, style).map((piece) => ({ index: emission.callIndex, function: { arguments: piece } }));
  const size = packed ? PACKED_FRAGMENTS : 1;
  return Array.from({ length: Math.ceil(fragments.length / size) }, (_, index) => ({ tool_calls: fragments.slice(index * size, (index + 1) * size) }));
}

const PACKED_FRAGMENTS = 3;

/** Some calls start in the same chunk as their arguments; not where a test pauses between the two. */
function startWithArguments(units: readonly Emission[], deltas: Delta[][], heldBefore: number | undefined): void {
  for (const [unit, emission] of units.entries()) {
    const next = units[unit + 1];
    if (emission.type !== 'call-start' || emission.callIndex % 2 === 1 || heldBefore === unit + 1) continue;
    if (next?.type !== 'call-arguments' || next.callIndex !== emission.callIndex) continue;
    const start = deltas[unit]?.[0];
    const first = deltas[unit + 1]?.shift();
    if (start === undefined || first === undefined) continue;
    start['tool_calls'] = [...asArray(start['tool_calls']), ...asArray(first['tool_calls'])];
  }
}

function reasoningTokensOf(step: ReplyStep, usage: ResolvedUsage | null): number {
  const thinking = step.parts.reduce((total, part) => total + (part.type === 'think' ? part.text.length : 0), 0);
  return thinking === 0 ? 0 : Math.min(estimateTokens(thinking), usage?.output ?? 0);
}

function splitDeltas(emission: Emission): Record<string, unknown>[] {
  switch (emission.type) {
    case 'text':
      return deltasOf(unsignedText(emission), true).map((content) => ({ content }));
    case 'think':
      return emission.signature === undefined ? deltasOf(emission.text, true).map((text) => ({ reasoning_content: text })) : [deltaOf(emission)];
    case 'call-arguments':
      return deltasOf(emission.piece, true).map((piece) => ({ tool_calls: [{ index: emission.callIndex, function: { arguments: piece } }] }));
    case 'redacted_think':
    case 'call-start':
      return [deltaOf(emission)];
  }
}

function deltaOf(emission: Emission): Record<string, unknown> {
  switch (emission.type) {
    case 'text':
      return { content: unsignedText(emission) };
    case 'think':
      if (emission.signature === undefined) return { reasoning_content: emission.text };
      return { reasoning_details: signedDetails(emission.text, emission.signature, 0) };
    case 'redacted_think':
      throw new TestkitError('thinkRedacted() is only supported by the anthropic protocol');
    case 'call-start':
      return {
        tool_calls: [{ index: emission.callIndex, id: emission.id, type: 'function', function: { name: emission.call.name, arguments: '' }, ...extrasOf(emission.call) }],
      };
    case 'call-arguments':
      return { tool_calls: [{ index: emission.callIndex, function: { arguments: emission.piece } }] };
  }
}

function signedDetails(text: string, signature: string, index: number) {
  return [
    { type: 'summary', index, summary: text },
    { type: 'encrypted', index, summary: '', encrypted: signature },
  ];
}

export function finishReasonOf(step: ReplyStep): string | null {
  const finish: FinishSpec | undefined = step.finish;
  if (finish === null) return null;
  if (finish === undefined) return step.parts.some((part) => part.type === 'call') ? 'tool_calls' : 'stop';
  if (typeof finish === 'object') return finish.raw;
  switch (finish) {
    case 'completed':
      return 'stop';
    case 'tool_calls':
      return 'tool_calls';
    case 'truncated':
      return 'length';
    case 'filtered':
      return 'content_filter';
    case 'paused':
      return 'pause_turn';
  }
}

function usageOf(usage: ResolvedUsage | null, reasoning?: number): Record<string, unknown> | undefined {
  if (usage === null) return undefined;
  const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
  return {
    prompt_tokens: prompt,
    completion_tokens: usage.output,
    total_tokens: prompt + usage.output,
    cached_tokens: usage.cacheRead,
    ...(reasoning === undefined ? {} : { completion_tokens_details: { reasoning_tokens: reasoning } }),
    prompt_tokens_details: { cached_tokens: usage.cacheRead },
  };
}

function errorBody(error: ErrorSpec): Record<string, unknown> {
  return { message: error.message, type: error.type ?? KIMI_ERRORS[error.status]?.type ?? 'testkit_error', code: error.code };
}

const SYSTEM_ROLES: ReadonlySet<unknown> = new Set(['system', 'developer']);

function promptPrefix(body: unknown): PromptPrefix {
  const record = asRecord(body);
  const messages = asArray(record['messages']);
  const firstConversational = messages.findIndex((message) => !SYSTEM_ROLES.has(asRecord(message)['role']));
  const systemCount = firstConversational === -1 ? messages.length : firstConversational;
  const labelOf = (message: unknown, index: number): string => `messages[${index}] ${stringOf(asRecord(message)['role'])}`;
  return {
    cacheKey: optionalString(record['prompt_cache_key']),
    model: optionalString(record['model']),
    segments: [
      promptSegment('params', 'params', pickedFields(record, ['model', 'reasoning_effort', 'thinking', 'response_format'])),
      ...messages.slice(0, systemCount).map((message, index) => promptSegment('system', labelOf(message, index), message)),
      ...asArray(record['tools']).map((tool, index) =>
        promptSegment('tools', `tools[${index}] ${stringOf(asRecord(asRecord(tool)['function'])['name'])}`, tool),
      ),
      ...messages
        .slice(systemCount)
        .map((message, offset) => {
          const entry = asRecord(message);
          const resultId = entry['role'] === 'tool' ? optionalString(entry['tool_call_id']) : undefined;
          return promptSegment('messages', labelOf(message, systemCount + offset), message, entry['role'] === 'assistant', resultId);
        }),
    ],
  };
}

function parseRequest(body: unknown): RequestView {
  const record = asRecord(body);
  const system: string[] = [];
  const messages: ViewMessage[] = [];
  const loadedTools = new Map<string, ViewTool>();
  for (const raw of asArray(record['messages'])) {
    const message = asRecord(raw);
    for (const tool of asArray(message['tools']).map(toolOf)) loadedTools.set(tool.name, tool);
    for (const name of asArray(message['unload_tools'])) loadedTools.delete(stringOf(name));
    const parts = contentParts(message['content']);
    const text = textOfParts(parts);
    switch (message['role']) {
      case 'system':
      case 'developer':
        if (text !== '') system.push(text);
        messages.push({ role: 'system', text, parts, calls: [] });
        break;
      case 'assistant':
        messages.push({
          role: 'assistant',
          text,
          parts,
          calls: asArray(message['tool_calls']).map(callOf),
          reasoning: optionalString(message['reasoning_content']),
        });
        break;
      case 'tool':
        messages.push({ role: 'tool', text, parts, calls: [], callId: optionalString(message['tool_call_id']) });
        break;
      default:
        messages.push({ role: 'user', text, parts, calls: [] });
    }
  }
  return {
    model: optionalString(record['model']),
    stream: record['stream'] === true,
    system: system.join('\n'),
    tools: asArray(record['tools']).map(toolOf),
    loadedTools: [...loadedTools.values()],
    messages,
  };
}

function toolOf(raw: unknown): ViewTool {
  const fn = asRecord(asRecord(raw)['function']);
  return { name: stringOf(fn['name']), description: optionalString(fn['description']), parameters: fn['parameters'] };
}

function callOf(raw: unknown): ViewCall {
  const call = asRecord(raw);
  const fn = asRecord(call['function']);
  return { id: stringOf(call['id']), name: stringOf(fn['name']), arguments: stringOf(fn['arguments']) };
}

function contentParts(content: unknown): ViewPart[] {
  return contentPartsOf(content, (part, raw) => {
    switch (part['type']) {
      case 'text':
        return { type: 'text', text: stringOf(part['text']) };
      case 'image_url':
        return { type: 'image', url: stringOf(asRecord(part['image_url'])['url']) };
      case 'video_url':
        return { type: 'video', url: stringOf(asRecord(part['video_url'])['url']) };
      default:
        return { type: 'other', raw };
    }
  });
}

function extrasOf(call: ToolCallSpec): Readonly<Record<string, unknown>> {
  return { ...call.extensions, ...(call.extras === undefined ? {} : { extras: call.extras }) };
}
