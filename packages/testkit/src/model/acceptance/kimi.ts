import { inlineVideoSeconds, kimiImageRefusal, mediaPartsOf } from '#/model/acceptance/media';
import { schemaProblems, schemaRejections } from '#/model/acceptance/mfjs';
import { misuse, preview, rejection, type AcceptanceInput, type Rejection } from '#/model/acceptance/shared';
import { KIMI_ERRORS } from '#/model/kimi-answers';
import { asArray, asRecord } from '#/model/protocols/json';

const NAME = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;
const NAME_LENGTH = 128;
const MEDIA_SCHEMES = /^(?:data:|ms:)/i;
const FILE = /^ms:\/\/(.+)$/i;
const EMPTY_DATA = /^data:[^,]*,$/i;
const VIDEO_SECONDS = 500;
const NOT_A_CONVERSATION = 'Invalid request: tokenization failed';

type Json = Record<string, unknown>;

/**
 * What the Kimi service refuses, in its own words. `test/recordings/kimi-requests.ts` asks for all of it, and for what it accepts in the same places.
 * Only the limit on the seconds of video comes from the documentation.
 */
export function kimiRejections(record: Json, messages: readonly Json[], input: AcceptanceInput): Rejection[] {
  return [
    ...toolProblems(record, messages),
    ...messages.flatMap((message, index) => messageProblems(message, index)),
    ...imageProblems(messages),
    ...fileProblems(messages, input),
    ...videoProblems(messages, input),
    ...reasoningProblems(record, messages, input),
  ];
}

export function isKimiToolMessage(message: Json): boolean {
  return message['role'] === 'system' && (message['tools'] !== undefined || message['unload_tools'] !== undefined);
}

interface Declaration {
  readonly where: string;
  /** The message that loads the tool; the list of tools has none. */
  readonly position?: number;
}

function toolProblems(record: Json, messages: readonly Json[]): Rejection[] {
  const problems: Rejection[] = [];
  const declared = new Map<string, Declaration>();
  const declare = (raw: unknown, declaration: Declaration): void => {
    const tool = asRecord(raw);
    const fn = asRecord(tool['function']);
    const name = fn['name'];
    if (tool['type'] !== 'builtin_function') problems.push(...nameProblems(name, declaration), ...parameterProblems(fn, declaration));
    if (typeof name !== 'string') return;
    const earlier = declared.get(name);
    if (earlier !== undefined) problems.push(rejection(`${declaration.where} declares tool ${JSON.stringify(name)} while ${earlier.where} still declares it, which Kimi rejects as a duplicate tool name`, duplicateText(name, earlier, declaration)));
    declared.set(name, declaration);
  };
  asArray(record['tools']).forEach((tool, index) => declare(tool, { where: `tools[${index}]` }));
  messages.forEach((message, position) => {
    asArray(message['tools']).forEach((tool, index) => declare(tool, { where: `messages[${position}].tools[${index}]`, position }));
    for (const name of asArray(message['unload_tools'])) {
      if (typeof name === 'string' && declared.delete(name)) continue;
      problems.push(
        rejection(
          `messages[${position}] (${String(message['role'])}) unloads tool ${JSON.stringify(name)}, which no earlier part of the request declares, and Kimi rejects it as an unloaded tool`,
          `unload_tools at message position ${position}: tool ${JSON.stringify(name)} is not declared or has already been unloaded`,
        ),
      );
    }
  });
  return problems;
}

function nameProblems(name: unknown, { where, position }: Declaration): Rejection[] {
  const allowed = typeof name === 'string' && NAME.test(name);
  if (allowed && name.length <= NAME_LENGTH) return [];
  const text = `${position === undefined ? '' : `message tools at position ${position} is invalid: `}function name is invalid, must start with a letter and can contain letters, numbers, underscores, and dashes`;
  return [rejection(`${where} has the name ${JSON.stringify(name)}, which Kimi rejects: tool names must match ${NAME.source} and have at most ${NAME_LENGTH} characters`, allowed ? `Invalid request: ${text}` : text)];
}

/** The service looks at the schemas in the list of tools only. A schema loaded in a message is held against the documentation, because the product builds both in the same way. */
function parameterProblems(fn: Json, { where, position }: Declaration): Rejection[] {
  if (fn['parameters'] === undefined) return [];
  const named = `${where} ${JSON.stringify(fn['name'])}`;
  return position === undefined ? schemaRejections(named, fn['parameters']) : schemaProblems(named, fn['parameters']);
}

function duplicateText(name: string, earlier: Declaration, later: Declaration): string {
  if (later.position === undefined) return `function name ${name} is duplicated`;
  if (earlier.position === undefined) return `duplicate tool name ${name} between request-level tools and message tools at message position ${later.position}`;
  return `duplicate tool name ${name} between message tools at positions ${earlier.position} and ${later.position}`;
}

function isBlank(text: unknown): boolean {
  return typeof text === 'string' && text !== '' && text.trim() === '';
}

function messageProblems(message: Json, position: number): Rejection[] {
  const { role, content } = message;
  const where = `messages[${position}] (${String(role)})`;
  const parts = asArray(content).map(asRecord);
  const empty = content === undefined || content === null || content === '' || (Array.isArray(content) && parts.length === 0);
  if (message['tools'] !== undefined) {
    if (content === undefined) return [];
    if (empty) return [misuse(`${where} carries empty content next to its tool declarations; Kimi takes it, but its documentation asks to leave content out`)];
    return [rejection(`${where} carries content next to its tool declarations, which Kimi rejects`, `message tools at position ${position} cannot be used with content`)];
  }
  if (message['unload_tools'] !== undefined) return [];
  const calls = asArray(message['tool_calls']).map((call) => asRecord(asRecord(call)['function']));
  const problems = calls.flatMap((call, index) => (call['name'] === '' ? [rejection(`${where} tool_calls[${index}] has no tool name, which Kimi rejects`, NOT_A_CONVERSATION)] : []));
  const emptyText = parts.findIndex((part) => part['type'] === 'text' && (part['text'] ?? '') === '');
  if (emptyText !== -1) problems.push(rejection(`${where} content[${emptyText}] is an empty text part, which Kimi rejects`, 'text content is empty'));
  const saysMore = role === 'assistant' && (calls.length > 0 || (typeof message['reasoning_content'] === 'string' && message['reasoning_content'] !== ''));
  const blank = parts.some(({ type, text }) => type === 'text' && isBlank(text)) || (!saysMore && (isBlank(content) || (role === 'tool' && empty)));
  if (blank) problems.push(misuse(`${where} carries blank text; Kimi takes it, but the product drops or replaces blank text for every service, because others refuse it`));
  if (empty && role !== 'tool' && !saysMore) problems.push(rejection(`${where} has no content, which Kimi rejects`, `the message at position ${position} with role '${String(role)}' must not be empty`));
  return problems;
}

function imageProblems(messages: readonly Json[]): Rejection[] {
  return mediaPartsOf(messages, 'image_url').flatMap(({ where, url, part }) => {
    if (url === undefined || !MEDIA_SCHEMES.test(url)) return [rejection(`${where} has the image URL ${preview(url ?? part['image_url'])}, which Kimi rejects as unsupported`, `Invalid request: unsupported image url: ${url ?? ''}`)];
    const refusal = kimiImageRefusal(url);
    return refusal === undefined ? [] : [rejection(`${where} has the image URL ${preview(url)}, whose data Kimi rejects: ${refusal}`, `Invalid request: ${refusal}`)];
  });
}

function fileProblems(messages: readonly Json[], { fileOf, checkFileReferences }: AcceptanceInput): Rejection[] {
  if (fileOf === undefined || checkFileReferences !== true) return [];
  return [...mediaPartsOf(messages, 'image_url'), ...mediaPartsOf(messages, 'video_url')].flatMap(({ where, url }) => {
    const id = FILE.exec(url ?? '')?.[1];
    if (id === undefined || fileOf(id) !== undefined) return [];
    return [rejection(`${where} refers to the file ${JSON.stringify(id)}, which was never uploaded to this service, and Kimi rejects it`, KIMI_ERRORS[404]?.message, 404)];
  });
}

function videoProblems(messages: readonly Json[], { fileOf, checkFileReferences }: AcceptanceInput): Rejection[] {
  const videos = mediaPartsOf(messages, 'video_url');
  const problems = checkFileReferences !== true ? [] : videos.flatMap(({ where, url, part }) => {
    if (url === undefined || !MEDIA_SCHEMES.test(url)) return [rejection(`${where} has the video URL ${preview(url ?? part['video_url'])}, which Kimi rejects as unsupported`, `Invalid request: unsupported video url: ${url ?? ''}`)];
    return EMPTY_DATA.test(url) ? [rejection(`${where} is a video without data, which Kimi rejects`, 'Invalid request: prepare video failed error, status code: 400, message: invalid file content')] : [];
  });
  const seconds = videos.reduce((total, { url = '' }) => {
    const id = FILE.exec(url)?.[1];
    return total + ((id === undefined ? inlineVideoSeconds(url) : fileOf?.(id)?.videoSeconds) ?? 0);
  }, 0);
  if (seconds <= VIDEO_SECONDS) return problems;
  return [...problems, rejection(`the videos of the request last ${seconds} seconds together, which Kimi rejects: a request may carry at most ${VIDEO_SECONDS} seconds of video`, `Invalid request: total video duration ${seconds}s exceeds the limit of ${VIDEO_SECONDS}s`)];
}

function reasoningProblems(record: Json, messages: readonly Json[], input: AcceptanceInput): Rejection[] {
  if (asRecord(record['thinking'])['type'] === 'disabled') return [];
  return messages.flatMap((message, index) => {
    if (message['role'] !== 'assistant') return [];
    const returned = asArray(message['tool_calls']).map((toolCall) => input.sent.reasoningBefore(asRecord(toolCall)['id'], input.model)).find((text) => text !== undefined && text !== '');
    const replayed = message['reasoning_content'] ?? undefined;
    if (returned === undefined || replayed === returned) return [];
    const problem = replayed === undefined ? 'drops the reasoning_content' : `sends back the reasoning_content ${preview(replayed)} where`;
    return [misuse(`messages[${index}] (assistant) ${problem} the model returned ${replayed === undefined ? 'with its tool calls' : preview(returned)}; Kimi asks for it without changes`)];
  });
}
