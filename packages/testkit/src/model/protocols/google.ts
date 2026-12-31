import { TestkitError } from '#/errors';
import { googleRejections } from '#/model/acceptance/google';
import { deltasOf, emissionsOf, type Emission } from '#/model/emission';
import {
  jsonResponse,
  objectArguments,
  SSE_HEADERS,
  sseData,
  type EncodeContext,
  type ProtocolCodec,
  type ResolvedUsage,
} from '#/model/protocols/codec';
import { pickedFields, promptSegment, type PromptPrefix } from '#/model/prompt-cache';
import { asArray, asRecord, optionalString, stringOf } from '#/model/protocols/json';
import type { ErrorSpec, ReplyStep, RequestView, ToolCallSpec, ViewCall, ViewMessage, ViewPart } from '#/model/types';
import { textOfParts } from '#/model/view';

export const googleCodec: ProtocolCodec = {
  name: 'google',
  matches: (path) => path.includes(':streamGenerateContent') || path.includes(':generateContent'),
  parseRequest,
  rejections: googleRejections,
  promptPrefix,
  encodeStream(step, context) {
    const emissions = emissionsOf({ ...step, interleaveCalls: false }, (callIndex, call) => context.callId(callIndex, call));
    const usage = usageOf(context.usage, context.asServed === true ? thinkingShareOf(step) : 0);
    const running = context.asServed === true && usage !== undefined ? { promptTokenCount: usage['promptTokenCount'] ?? 0, totalTokenCount: usage['promptTokenCount'] ?? 0 } : undefined;
    const segments = emissions.flatMap((emission, unit) => {
      if (emission.type === 'text' && emission.signature === undefined) {
        return deltasOf(emission.text, context.asServed).map((text) => ({ unit, data: sseData(responseOf(context, [{ text }], undefined, running)) }));
      }
      const part = partOfEmission(emission);
      return part === undefined ? [] : [{ unit, data: sseData(responseOf(context, [part], undefined, running)) }];
    });
    return {
      headers: SSE_HEADERS,
      segments,
      trailer: [sseData(responseOf(context, context.asServed === true ? [{ text: '' }] : [], finishReasonOf(step), usage))],
    };
  },
  encodeStreamError(error) {
    return JSON.stringify(errorBody(error));
  },
  encodeJson(step, context) {
    const emissions = emissionsOf({ ...step, interleaveCalls: false }, (callIndex, call) => context.callId(callIndex, call));
    const parts = emissions.flatMap((emission) => {
      const part = partOfEmission(emission);
      return part === undefined ? [] : [part];
    });
    return jsonResponse(200, responseOf(context, parts, finishReasonOf(step), usageOf(context.usage)));
  },
  encodeError(error) {
    const { 'retry-after': _inBody, ...headers } = error.headers ?? {};
    return jsonResponse(error.status, error.body ?? errorBody(error), headers);
  },
};

function errorBody(error: ErrorSpec): Record<string, unknown> {
  const retryAfter = error.headers?.['retry-after'];
  const details = retryAfter === undefined ? undefined : [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: `${retryAfter}s` }];
  return { error: { code: error.status, message: error.message, status: error.type ?? statusOf(error.status), details } };
}

function responseOf(
  context: EncodeContext,
  parts: readonly Record<string, unknown>[],
  finishReason?: string | null,
  usageMetadata?: Record<string, number>,
): Record<string, unknown> {
  return {
    candidates: [{ content: { role: 'model', parts }, finishReason: finishReason ?? undefined, index: 0 }],
    usageMetadata,
    modelVersion: context.model,
    responseId: context.responseId,
  };
}

function partOfEmission(emission: Emission): Record<string, unknown> | undefined {
  switch (emission.type) {
    case 'text':
      return { text: emission.text, thoughtSignature: emission.signature };
    case 'think':
      return { text: emission.text, thought: true, thoughtSignature: emission.signature };
    case 'redacted_think':
      throw new TestkitError('thinkRedacted() is only supported by the anthropic protocol');
    case 'call-start':
      return { functionCall: { id: emission.id, name: emission.call.name, args: objectArguments(emission.call, 'google') }, ...thoughtSignatureOf(emission.call) };
    case 'call-arguments':
      return undefined;
  }
}

function thinkingShareOf(step: ReplyStep): number {
  const sizes = step.parts.map((part) => (part.type === 'call' ? JSON.stringify(part.call.args).length + part.call.name.length : part.type === 'redacted_think' ? 0 : part.text.length));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const thinking = step.parts.reduce((sum, part, index) => sum + (part.type === 'think' ? (sizes[index] ?? 0) : 0), 0);
  return total === 0 ? 0 : thinking / total;
}

function usageOf(usage: ResolvedUsage | null, thinkingShare = 0): Record<string, number> | undefined {
  if (usage === null) return undefined;
  const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
  const thoughts = Math.round(usage.output * thinkingShare);
  return {
    promptTokenCount: prompt,
    candidatesTokenCount: usage.output - thoughts,
    ...(thoughts === 0 ? {} : { thoughtsTokenCount: thoughts }),
    cachedContentTokenCount: usage.cacheRead,
    totalTokenCount: prompt + usage.output,
  };
}

function finishReasonOf(step: ReplyStep): string | null {
  const finish = step.finish;
  if (finish === null) return null;
  if (finish === undefined) return 'STOP';
  if (typeof finish === 'object') return finish.raw;
  switch (finish) {
    case 'completed':
    case 'tool_calls':
      return 'STOP';
    case 'truncated':
      return 'MAX_TOKENS';
    case 'filtered':
      return 'SAFETY';
    case 'paused':
      return 'OTHER';
  }
}

function statusOf(status: number): string {
  switch (status) {
    case 400:
      return 'INVALID_ARGUMENT';
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'PERMISSION_DENIED';
    case 404:
      return 'NOT_FOUND';
    case 413:
    case 429:
      return 'RESOURCE_EXHAUSTED';
    case 503:
      return 'UNAVAILABLE';
    default:
      return 'INTERNAL';
  }
}

function modelOfPath(path: string): string | undefined {
  return /\/models\/([^/:]+):/.exec(path)?.[1];
}

function promptPrefix(body: unknown, path: string): PromptPrefix {
  const record = asRecord(body);
  const contents = asArray(record['contents']);
  const callIds = new GoogleToolCallIds(contents);
  const declarations = asArray(record['tools']).flatMap((tool) => {
    const functions = asRecord(tool)['functionDeclarations'];
    return functions === undefined ? [tool] : asArray(functions);
  });
  return {
    model: modelOfPath(path),
    segments: [
      promptSegment('params', 'params', {
        model: modelOfPath(path),
        ...pickedFields(asRecord(record['generationConfig']), ['thinkingConfig', 'responseMimeType', 'responseJsonSchema', 'responseSchema']),
      }),
      ...(record['systemInstruction'] === undefined ? [] : [promptSegment('system', 'systemInstruction', record['systemInstruction'])]),
      ...declarations.map((declaration, index) => promptSegment('tools', `tools[${index}] ${stringOf(asRecord(declaration)['name'])}`, declaration)),
      ...contents.flatMap((raw, index) => {
        const content = asRecord(raw);
        const label = `contents[${index}] ${stringOf(content['role'])}`;
        const fromModel = content['role'] === 'model';
        return [
          promptSegment('messages', label, { ...content, parts: undefined }, fromModel),
          ...asArray(content['parts']).map((part, position) => {
            const resultId = callIds.resultIdForPart(asRecord(part));
            return promptSegment('messages', `${label} parts[${position}]`, part, fromModel, resultId);
          }),
        ];
      }),
    ],
  };
}

function parseRequest(body: unknown, path: string): RequestView {
  const record = asRecord(body);
  const contents = asArray(record['contents']);
  const callIds = new GoogleToolCallIds(contents);
  const messages: ViewMessage[] = [];
  for (const raw of contents) {
    const content = asRecord(raw);
    const role = content['role'] === 'model' ? 'assistant' : 'user';
    const wireParts = asArray(content['parts']);
    const contentMessages: ViewMessage[] = [];
    let parts: ViewPart[] = [];
    const calls: ViewCall[] = [];
    const reasoning: string[] = [];
    for (const rawPart of wireParts) {
      const part = asRecord(rawPart);
      if (part['functionCall'] !== undefined) {
        const functionCall = asRecord(part['functionCall']);
        const name = stringOf(functionCall['name']);
        calls.push({ id: callIds.forCall(name, functionCall['id']), name, arguments: JSON.stringify(functionCall['args'] ?? {}) });
      } else if (part['functionResponse'] !== undefined) {
        if (role === 'user' && parts.length > 0) {
          contentMessages.push({ role, text: textOfParts(parts), parts, calls: [] });
          parts = [];
        }
        const response = asRecord(part['functionResponse']);
        const name = stringOf(response['name']);
        const text = JSON.stringify(response['response'] ?? {});
        contentMessages.push({ role: 'tool', text, parts: [{ type: 'text', text }, ...asArray(response['parts']).map((nested) => viewPartOf(asRecord(nested)))], calls: [], callId: callIds.forResult(name, response['id']) });
      } else if (part['thought'] === true) {
        reasoning.push(stringOf(part['text']));
      } else {
        const viewPart = viewPartOf(part);
        const result = contentMessages.at(-1);
        if (role === 'user' && parts.length === 0 && result?.role === 'tool' && (viewPart.type === 'image' || viewPart.type === 'video')) {
          contentMessages[contentMessages.length - 1] = { ...result, parts: [...result.parts, viewPart] };
        } else {
          parts.push(viewPart);
        }
      }
    }
    if (role === 'assistant') {
      contentMessages.push({ role, text: textOfParts(parts), parts, calls, reasoning: reasoning.length === 0 ? undefined : reasoning.join('') });
    } else if (parts.length > 0 || wireParts.length === 0) {
      contentMessages.push({ role, text: textOfParts(parts), parts, calls: [] });
    }
    messages.push(...withOpeningPartsAfterTheirResults(contentMessages));
  }
  return {
    model: modelOfPath(path),
    stream: path.includes(':streamGenerateContent'),
    system: asArray(asRecord(record['systemInstruction'])['parts'])
      .map((part) => stringOf(asRecord(part)['text']))
      .join('\n'),
    tools: asArray(record['tools']).flatMap((tool) =>
      asArray(asRecord(tool)['functionDeclarations']).map((declaration) => {
        const fn = asRecord(declaration);
        return {
          name: stringOf(fn['name']),
          description: optionalString(fn['description']),
          parameters: fn['parameters'] ?? fn['parametersJsonSchema'],
        };
      }),
    ),
    messages,
  };
}

function withOpeningPartsAfterTheirResults(contentMessages: readonly ViewMessage[]): readonly ViewMessage[] {
  const [opening, ...rest] = contentMessages;
  const firstAfterResults = rest.findIndex((message) => message.role !== 'tool');
  const resultCount = firstAfterResults === -1 ? rest.length : firstAfterResults;
  if (opening?.role !== 'user' || resultCount === 0) return contentMessages;
  return [...rest.slice(0, resultCount), opening, ...rest.slice(resultCount)];
}

class GoogleToolCallIds {
  private readonly used = new Set<string>();
  private readonly pendingByName = new Map<string, string[]>();
  private sequence = 0;

  constructor(contents: readonly unknown[]) {
    for (const content of contents) {
      for (const rawPart of asArray(asRecord(content)['parts'])) {
        const part = asRecord(rawPart);
        const id = asRecord(part['functionCall'] ?? part['functionResponse'])['id'];
        if (typeof id === 'string') this.used.add(id);
      }
    }
  }

  resultIdForPart(part: Record<string, unknown>): string | undefined {
    if (part['functionCall'] !== undefined) {
      const call = asRecord(part['functionCall']);
      this.forCall(stringOf(call['name']), call['id']);
    } else if (part['functionResponse'] !== undefined) {
      const response = asRecord(part['functionResponse']);
      return this.forResult(stringOf(response['name']), response['id']);
    }
    return undefined;
  }

  forCall(name: string, wireId: unknown): string {
    if (typeof wireId === 'string') return wireId;
    const id = this.allocate(name);
    const pending = this.pendingByName.get(name) ?? [];
    pending.push(id);
    this.pendingByName.set(name, pending);
    return id;
  }

  forResult(name: string, wireId: unknown): string {
    return optionalString(wireId) ?? this.pendingByName.get(name)?.shift() ?? this.allocate(name);
  }

  private allocate(name: string): string {
    let id = name;
    while (this.used.has(id)) {
      this.sequence += 1;
      id = `${name}#${this.sequence}`;
    }
    this.used.add(id);
    return id;
  }
}

function viewPartOf(part: Record<string, unknown>): ViewPart {
  if (typeof part['text'] === 'string') return { type: 'text', text: part['text'] };
  const inline = asRecord(part['inlineData']);
  const file = asRecord(part['fileData']);
  const mediaType = optionalString(inline['mimeType']) ?? optionalString(file['mimeType']);
  const url = part['inlineData'] !== undefined ? `data:${mediaType ?? 'application/octet-stream'};base64,${stringOf(inline['data'])}` : stringOf(file['fileUri']);
  if (part['inlineData'] === undefined && part['fileData'] === undefined) return { type: 'other', raw: part };
  return { type: mediaType?.startsWith('video/') === true ? 'video' : 'image', url, mediaType };
}

function thoughtSignatureOf(call: ToolCallSpec): { readonly thoughtSignature?: string } {
  const signature = call.extras?.['thought_signature_b64'];
  return typeof signature === 'string' ? { thoughtSignature: signature } : {};
}
