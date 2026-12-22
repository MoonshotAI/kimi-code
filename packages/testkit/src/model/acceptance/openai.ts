import { inlineVideoSeconds, mediaTypeOf } from '#/model/acceptance/media';
import { kimiRootProblem, mfjsProblems } from '#/model/acceptance/mfjs';
import { sameJson } from '#/model/acceptance/sent';
import { misuse, nameProblem, objectRootProblem, preview, rejection, type AcceptanceInput, type ChatDialect, type Rejection } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const OPENAI_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const KIMI_NAME = /^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$/;

const EMPTY_TEXT = 'Invalid request: text content is empty';
const MEDIA_SCHEMES = { openai: /^(?:data:|https?:)/i, kimi: /^(?:data:|ms:)/i } as const;
const KIMI_FILE = /^ms:\/\/(.+)$/i;
const KIMI_IMAGES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp', 'image/heic', 'image/heif']);
const KIMI_VIDEO_SECONDS = 500;
const EMPTY_DATA = /^data:[^,]*,$/i;

type Json = Record<string, unknown>;

export function openaiRejections(input: AcceptanceInput): Rejection[] {
  const record = asRecord(input.body);
  const messages = asArray(record['messages']).map(asRecord);
  const kimi = input.dialect === 'kimi' || messages.some(isKimiToolMessage);
  return [
    ...(kimi ? [...kimiProblems(record, messages), ...kimiFileProblems(messages, input), ...kimiVideoProblems(messages, input), ...reasoningProblems(record, messages, input)] : openaiProblems(record)),
    ...imageProblems(messages, kimi ? 'kimi' : 'openai', input),
    ...echoProblems(messages, input),
  ];
}

function imageProblems(messages: readonly Json[], dialect: ChatDialect, input: AcceptanceInput): Rejection[] {
  return messages.flatMap((message, index) =>
    asArray(message['content']).map(asRecord).flatMap((part, partIndex) => {
      if (part['type'] !== 'image_url') return [];
      const url = mediaUrlOf(part);
      const mediaType = url === undefined ? undefined : mediaTypeOf(url);
      if (url !== undefined && EMPTY_DATA.test(url)) return [rejection(`messages[${index}] (${String(message['role'])}) content[${partIndex}] is an image without data, which ${dialect === 'kimi' ? 'Kimi' : 'an OpenAI-compatible service'} rejects`, 'Invalid request: image data is empty')];
      if (url !== undefined && MEDIA_SCHEMES[dialect].test(url) && (dialect !== 'kimi' || mediaType === undefined || KIMI_IMAGES.has(mediaType))) return [];
      if (dialect === 'openai' && input.checkFileReferences !== true && KIMI_FILE.test(url ?? '')) return [];
      return [
        rejection(
          `messages[${index}] (${String(message['role'])}) content[${partIndex}] has the image URL ${preview(url ?? part['image_url'])}, which ${dialect === 'kimi' ? 'Kimi' : 'an OpenAI-compatible service'} rejects as unsupported`,
          dialect === 'kimi' ? 'Invalid request: unsupported image url' : 'Unsupported image_url format',
        ),
      ];
    }),
  );
}

function kimiFileProblems(messages: readonly Json[], input: AcceptanceInput): Rejection[] {
  const { fileOf, checkFileReferences } = input;
  if (fileOf === undefined || checkFileReferences !== true) return [];
  return messages.flatMap((message, index) =>
    asArray(message['content']).map(asRecord).flatMap((part, partIndex) => {
      const id = KIMI_FILE.exec(mediaUrlOf(part) ?? '')?.[1];
      if (id === undefined || fileOf(id) !== undefined) return [];
      return [rejection(`messages[${index}] (${String(message['role'])}) content[${partIndex}] refers to the file ${JSON.stringify(id)}, which was never uploaded to this service, and Kimi rejects it`, `Invalid request: failed to validate ${String(part['type'])} content: blob ID ${id} does not exist`)];
    }),
  );
}

function kimiVideoProblems(messages: readonly Json[], input: AcceptanceInput): Rejection[] {
  const foreign = messages.flatMap((message, index) =>
    asArray(message['content']).map(asRecord).flatMap((part, partIndex) => {
      const url = mediaUrlOf(part);
      if (input.checkFileReferences !== true || part['type'] !== 'video_url' || (url !== undefined && MEDIA_SCHEMES.kimi.test(url) && !EMPTY_DATA.test(url))) return [];
      return [rejection(`messages[${index}] (${String(message['role'])}) content[${partIndex}] has the video URL ${preview(url ?? part['video_url'])}, which Kimi rejects as unsupported`, 'Invalid request: unsupported video url')];
    }),
  );
  const seconds = messages
    .flatMap((message) => asArray(message['content']).map(asRecord))
    .filter((part) => part['type'] === 'video_url')
    .reduce((total, part) => {
      const url = mediaUrlOf(part) ?? '';
      const id = KIMI_FILE.exec(url)?.[1];
      return total + ((id === undefined ? inlineVideoSeconds(url) : input.fileOf?.(id)?.videoSeconds) ?? 0);
    }, 0);
  if (seconds <= KIMI_VIDEO_SECONDS) return foreign;
  return [...foreign, rejection(`the videos of the request last ${seconds} seconds together, which Kimi rejects: a request may carry at most ${KIMI_VIDEO_SECONDS} seconds of video`, `Invalid request: total video duration ${seconds}s exceeds the limit of ${KIMI_VIDEO_SECONDS}s`)];
}

function reasoningProblems(record: Json, messages: readonly Json[], input: AcceptanceInput): Rejection[] {
  if (asRecord(record['thinking'])['type'] === 'disabled') return [];
  return messages.flatMap((message, index) => {
    if (message['role'] !== 'assistant') return [];
    const returned = asArray(message['tool_calls']).map((toolCall) => input.sent.reasoningBefore(asRecord(toolCall)['id'], input.model)).find((text) => text !== undefined && text !== '');
    const replayed = message['reasoning_content'] ?? undefined;
    if (returned === undefined || replayed === returned) return [];
    if (replayed === undefined) {
      return [rejection(`messages[${index}] (assistant) drops the reasoning_content the model returned with its tool calls, which Kimi rejects while thinking is on`, `thinking is enabled but reasoning_content is missing in assistant tool call message at index ${index}`)];
    }
    return [misuse(`messages[${index}] (assistant) sends back the reasoning_content ${preview(replayed)} where the model returned ${preview(returned)}; Kimi asks for it without changes`)];
  });
}

function mediaUrlOf(part: Json): string | undefined {
  const media = part[String(part['type'])];
  const url = typeof media === 'string' ? media : asRecord(media)['url'];
  return typeof url === 'string' ? url : undefined;
}

function echoProblems(messages: readonly Json[], input: AcceptanceInput): Rejection[] {
  return messages.flatMap((message, index) => {
    if (message['role'] !== 'assistant') return [];
    return asArray(message['tool_calls']).map(asRecord).flatMap((toolCall, callIndex) => {
      const extensions = input.sent.call(toolCall['id'], input.model)?.extensions ?? {};
      const lost = Object.keys(extensions).filter((key) => !sameJson(toolCall[key], extensions[key]));
      if (lost.length === 0) return [];
      return [rejection(`messages[${index}].tool_calls[${callIndex}] ${JSON.stringify(toolCall['id'])} does not send back the extension fields ${lost.join(', ')} that the service returned with the call, which an OpenAI-compatible service that returns them rejects`)];
    });
  });
}

function openaiProblems(record: Json): Rejection[] {
  const contentless = asArray(record['messages']).map(asRecord).flatMap((message, index) =>
    message['role'] === 'assistant' && (message['content'] ?? undefined) === undefined && asArray(message['tool_calls']).length === 0 && message['function_call'] === undefined
      ? [rejection(`messages[${index}] (assistant) has neither content nor tool_calls, which OpenAI-compatible services reject`)]
      : [],
  );
  return [...contentless, ...toolProblems(record)];
}

function toolProblems(record: Json): Rejection[] {
  return asArray(record['tools']).flatMap((raw, index) => {
    const tool = asRecord(raw);
    if (tool['type'] !== 'function') return [];
    const fn = asRecord(tool['function']);
    const where = `tools[${index}]`;
    return [
      nameProblem(where, fn['name'], OPENAI_NAME, 'OpenAI'),
      fn['parameters'] === undefined ? undefined : objectRootProblem(`${where} ${JSON.stringify(fn['name'])}`, fn['parameters'], 'an OpenAI-compatible service'),
    ].filter((problem) => problem !== undefined);
  });
}

function kimiProblems(record: Json, messages: readonly Json[]): Rejection[] {
  const problems: Rejection[] = [];
  const declared = new Map<string, string>();
  const declare = (raw: unknown, where: string): void => {
    const tool = asRecord(raw);
    problems.push(...kimiToolProblems(tool, where));
    const name = toolNameOf(tool);
    if (name === undefined) return;
    const earlier = declared.get(name);
    if (earlier !== undefined) {
      problems.push(rejection(`${where} declares tool ${JSON.stringify(name)} while ${earlier} still declares it, which Kimi rejects as a duplicate tool name`));
    }
    declared.set(name, where);
  };
  asArray(record['tools']).forEach((tool, index) => declare(tool, `tools[${index}]`));
  messages.forEach((message, index) => {
    const where = `messages[${index}] (${String(message['role'])})`;
    if (message['tools'] !== undefined) {
      if (message['content'] !== undefined) {
        problems.push(rejection(`${where} carries content next to its tool declarations, which Kimi rejects: a dynamic tool message must omit content`));
      }
      asArray(message['tools']).forEach((tool, toolIndex) => declare(tool, `messages[${index}].tools[${toolIndex}]`));
      return;
    }
    if (message['unload_tools'] !== undefined) {
      for (const name of asArray(message['unload_tools'])) {
        if (typeof name === 'string' && declared.delete(name)) continue;
        problems.push(rejection(`${where} unloads tool ${JSON.stringify(name)}, which no earlier part of the request declares, and Kimi rejects it as an unloaded tool`));
      }
      return;
    }
    const problem = kimiContentProblem(message, where);
    if (problem !== undefined) problems.push(problem);
  });
  return problems;
}

function kimiToolProblems(tool: Json, where: string): Rejection[] {
  if (tool['type'] === 'builtin_function') return [];
  const fn = asRecord(tool['function']);
  const named = `${where} ${JSON.stringify(fn['name'])}`;
  if (fn['parameters'] === undefined) return [nameProblem(where, fn['name'], KIMI_NAME, 'Kimi'), rejection(`${named} has no parameters, which Kimi rejects`)].filter((problem) => problem !== undefined);
  return [
    nameProblem(where, fn['name'], KIMI_NAME, 'Kimi'),
    kimiRootProblem(named, fn['parameters']),
    ...mfjsProblems(named, fn['parameters']),
  ].filter((problem) => problem !== undefined);
}

function kimiContentProblem(message: Json, where: string): Rejection | undefined {
  const content = message['content'];
  const carriesOther = message['role'] === 'assistant' && (asArray(message['tool_calls']).length > 0 || isText(message['reasoning_content']));
  if (content === undefined || content === null) return carriesOther ? undefined : rejection(`${where} has no content, which Kimi rejects`, EMPTY_TEXT);
  if (typeof content === 'string') return carriesOther || isText(content) ? undefined : rejection(`${where} has blank content, which Kimi rejects as empty text content`, EMPTY_TEXT);
  const parts = asArray(content).map(asRecord);
  if (parts.length === 0) return rejection(`${where} has an empty content array, which Kimi rejects`, EMPTY_TEXT);
  const blank = parts.findIndex((part) => part['type'] === 'text' && !isText(part['text']));
  return blank === -1 ? undefined : rejection(`${where} content[${blank}] is a blank text part, which Kimi rejects as empty text content`, EMPTY_TEXT);
}

function isText(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

function toolNameOf(tool: Json): string | undefined {
  const name = asRecord(tool['function'])['name'];
  return typeof name === 'string' ? name : undefined;
}

function isKimiToolMessage(message: Json): boolean {
  return message['role'] === 'system' && (message['tools'] !== undefined || message['unload_tools'] !== undefined);
}
