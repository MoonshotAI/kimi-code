import { kimiRootProblem, mfjsProblems } from '#/model/acceptance/mfjs';
import { sameJson } from '#/model/acceptance/sent';
import { nameProblem, objectRootProblem, type AcceptanceInput } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const OPENAI_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const KIMI_NAME = /^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$/;

type Json = Record<string, unknown>;

export function openaiRequestProblems(input: AcceptanceInput): string[] {
  const record = asRecord(input.body);
  const messages = asArray(record['messages']).map(asRecord);
  const kimi = input.dialect === 'kimi' || messages.some(isKimiToolMessage);
  return [...(kimi ? kimiProblems(record, messages) : openaiProblems(record)), ...echoProblems(messages, input)];
}

function echoProblems(messages: readonly Json[], input: AcceptanceInput): string[] {
  return messages.flatMap((message, index) => {
    if (message['role'] !== 'assistant') return [];
    return asArray(message['tool_calls']).map(asRecord).flatMap((toolCall, callIndex) => {
      const extensions = input.sent.call(toolCall['id'], input.model)?.extensions ?? {};
      const lost = Object.keys(extensions).filter((key) => !sameJson(toolCall[key], extensions[key]));
      if (lost.length === 0) return [];
      return [`messages[${index}].tool_calls[${callIndex}] ${JSON.stringify(toolCall['id'])} does not send back the extension fields ${lost.join(', ')} that the service returned with the call, which an OpenAI-compatible service that returns them rejects`];
    });
  });
}

function openaiProblems(record: Json): string[] {
  const contentless = asArray(record['messages']).map(asRecord).flatMap((message, index) =>
    message['role'] === 'assistant' && (message['content'] ?? undefined) === undefined && asArray(message['tool_calls']).length === 0 && message['function_call'] === undefined
      ? [`messages[${index}] (assistant) has neither content nor tool_calls, which OpenAI-compatible services reject`]
      : [],
  );
  return [...contentless, ...toolProblems(record)];
}

function toolProblems(record: Json): string[] {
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

function kimiProblems(record: Json, messages: readonly Json[]): string[] {
  const problems: string[] = [];
  const declared = new Map<string, string>();
  const declare = (raw: unknown, where: string): void => {
    const tool = asRecord(raw);
    problems.push(...kimiToolProblems(tool, where));
    const name = toolNameOf(tool);
    if (name === undefined) return;
    const earlier = declared.get(name);
    if (earlier !== undefined) {
      problems.push(`${where} declares tool ${JSON.stringify(name)} while ${earlier} still declares it, which Kimi rejects as a duplicate tool name`);
    }
    declared.set(name, where);
  };
  asArray(record['tools']).forEach((tool, index) => declare(tool, `tools[${index}]`));
  messages.forEach((message, index) => {
    const where = `messages[${index}] (${String(message['role'])})`;
    if (message['tools'] !== undefined) {
      if (message['content'] !== undefined) {
        problems.push(`${where} carries content next to its tool declarations, which Kimi rejects: a dynamic tool message must omit content`);
      }
      asArray(message['tools']).forEach((tool, toolIndex) => declare(tool, `messages[${index}].tools[${toolIndex}]`));
      return;
    }
    if (message['unload_tools'] !== undefined) {
      for (const name of asArray(message['unload_tools'])) {
        if (typeof name === 'string' && declared.delete(name)) continue;
        problems.push(`${where} unloads tool ${JSON.stringify(name)}, which no earlier part of the request declares, and Kimi rejects it as an unloaded tool`);
      }
      return;
    }
    const problem = kimiContentProblem(message, where);
    if (problem !== undefined) problems.push(problem);
  });
  return problems;
}

function kimiToolProblems(tool: Json, where: string): string[] {
  if (tool['type'] === 'builtin_function') return [];
  const fn = asRecord(tool['function']);
  const named = `${where} ${JSON.stringify(fn['name'])}`;
  if (fn['parameters'] === undefined) return [nameProblem(where, fn['name'], KIMI_NAME, 'Kimi'), `${named} has no parameters, which Kimi rejects`].filter((problem) => problem !== undefined);
  return [
    nameProblem(where, fn['name'], KIMI_NAME, 'Kimi'),
    kimiRootProblem(named, fn['parameters']),
    ...mfjsProblems(named, fn['parameters']),
  ].filter((problem) => problem !== undefined);
}

function kimiContentProblem(message: Json, where: string): string | undefined {
  const content = message['content'];
  const carriesOther = message['role'] === 'assistant' && (asArray(message['tool_calls']).length > 0 || isText(message['reasoning_content']));
  if (content === undefined || content === null) return carriesOther ? undefined : `${where} has no content, which Kimi rejects`;
  if (typeof content === 'string') return carriesOther || isText(content) ? undefined : `${where} has blank content, which Kimi rejects as empty text content`;
  const parts = asArray(content).map(asRecord);
  if (parts.length === 0) return `${where} has an empty content array, which Kimi rejects`;
  const blank = parts.findIndex((part) => part['type'] === 'text' && !isText(part['text']));
  return blank === -1 ? undefined : `${where} content[${blank}] is a blank text part, which Kimi rejects as empty text content`;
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
