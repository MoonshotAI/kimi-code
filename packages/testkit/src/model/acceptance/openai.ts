import { isKimiToolMessage, kimiRejections } from '#/model/acceptance/kimi';
import { mediaPartsOf } from '#/model/acceptance/media';
import { sameJson } from '#/model/acceptance/sent';
import { nameProblem, objectRootProblem, preview, rejection, type AcceptanceInput, type Rejection } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const OPENAI_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const IMAGE_SCHEMES = /^(?:data:|https?:)/i;
const KIMI_FILE = /^ms:\/\/./i;
const EMPTY_DATA = /^data:[^,]*,$/i;

type Json = Record<string, unknown>;

export function openaiRejections(input: AcceptanceInput): Rejection[] {
  const record = asRecord(input.body);
  const messages = asArray(record['messages']).map(asRecord);
  const kimi = input.dialect === 'kimi' || messages.some(isKimiToolMessage);
  return [...(kimi ? kimiRejections(record, messages, input) : [...openaiProblems(record), ...imageProblems(messages, input)]), ...echoProblems(messages, input)];
}

function imageProblems(messages: readonly Json[], input: AcceptanceInput): Rejection[] {
  return mediaPartsOf(messages, 'image_url').flatMap(({ where, url, part }) => {
    if (url !== undefined && EMPTY_DATA.test(url)) return [rejection(`${where} is an image without data, which an OpenAI-compatible service rejects`, 'Invalid request: image data is empty')];
    if (url !== undefined && (IMAGE_SCHEMES.test(url) || (input.checkFileReferences !== true && KIMI_FILE.test(url)))) return [];
    return [rejection(`${where} has the image URL ${preview(url ?? part['image_url'])}, which an OpenAI-compatible service rejects as unsupported`, 'Unsupported image_url format')];
  });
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

